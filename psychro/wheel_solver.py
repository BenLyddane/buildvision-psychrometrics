"""Recover wheel inlet states from one known station on each airstream.

The forward engine remains the authority for physical validation. Fixed mass
flows make moisture and temperature (or enthalpy) two independent linear
balances. Only an actual purge volume at an unknown supply outlet needs a
scalar closure to recover its dry-air mass.
"""
import math

import psychrolib as psy

from .engine import calculate_state, simulate_process


def _solve_pair(supply_row, exhaust_row, supply_value, exhaust_value):
    a, b = supply_row
    c, d = exhaust_row
    determinant = a * d - b * c
    if abs(determinant) <= 1e-10 * max(1, abs(a * d), abs(b * c)):
        raise ValueError("These known wheel stations and effectiveness values do not determine stable, unique inlet states. Choose a different known station or effectiveness.")
    result = ((supply_value * d - b * exhaust_value) / determinant,
              (a * exhaust_value - supply_value * c) / determinant)
    if not all(math.isfinite(value) for value in result):
        raise ValueError("These wheel conditions do not produce finite inlet states.")
    return result


def _inlets(known_s, known_e, points, mass_s, mass_e, purge, effectiveness):
    if min(mass_s, mass_e) <= 0 or not 0 <= purge < mass_s:
        raise ValueError("Known airflow and purge must leave positive outside, return, and delivered supply dry-air mass flows.")
    if not 1e-6 <= mass_e / mass_s <= 1e6:
        raise ValueError("The recovered return / outside dry-air mass-flow ratio is outside the supported range.")
    total = effectiveness.get("total_effectiveness")
    latent = total if total is not None else effectiveness.get("latent_effectiveness", 0)
    approach = latent * min(mass_s, mass_e) / mass_s
    exhaust_approach = (mass_s * approach + purge * (1 - approach)) / (mass_e + purge)
    supply_row = (1, 0) if points["supply"] == "inlet" else (1 - approach, approach)
    exhaust_row = (0, 1) if points["exhaust"] == "inlet" else (exhaust_approach, 1 - exhaust_approach)
    ws, we = _solve_pair(supply_row, exhaust_row, known_s["humidity_ratio"], known_e["humidity_ratio"])
    wso = (1 - approach) * ws + approach * we
    weo = exhaust_approach * ws + (1 - exhaust_approach) * we
    if min(ws, we, wso, weo) < -1e-12:
        raise ValueError("These known wheel stations imply a negative inlet humidity ratio.")
    ws, we, wso, weo = (max(0, value) for value in (ws, we, wso, weo))
    cps, cpe, cpso, cpeo = (1.006 + 1.86 * w for w in (ws, we, wso, weo))
    if total is not None:
        hs, he = _solve_pair(supply_row, exhaust_row, known_s["enthalpy"], known_e["enthalpy"])
        ts, te = (hs - 2501 * ws) / cps, (he - 2501 * we) / cpe
        hso = (1 - approach) * hs + approach * he
        tso = (hso - 2501 * wso) / cpso
    else:
        sensible_approach = effectiveness["sensible_effectiveness"] * min(mass_s * cps, mass_e * cpe) / (mass_s * cps)
        supply_t_row = (1, 0) if points["supply"] == "inlet" else (1 - sensible_approach, sensible_approach)
        exhaust_t_row = (0, 1) if points["exhaust"] == "inlet" else (
            (mass_s * cps - (mass_s - purge) * cpso * (1 - sensible_approach)) / ((mass_e + purge) * cpeo),
            (mass_e * cpe - (mass_s - purge) * cpso * sensible_approach) / ((mass_e + purge) * cpeo),
        )
        ts, te = _solve_pair(supply_t_row, exhaust_t_row, known_s["dry_bulb"], known_e["dry_bulb"])
        tso = (1 - sensible_approach) * ts + sensible_approach * te
    return {"dry_bulb": ts, "humidity_ratio": ws}, {"dry_bulb": te, "humidity_ratio": we}, tso, wso


def _purge_mass_roots(known_s, known_e, points, supply_mass, exhaust_out_mass, volume, pressure, effectiveness):
    lower = max(0, exhaust_out_mass - 1e6 * supply_mass)
    upper = min(supply_mass, exhaust_out_mass - 1e-6 * supply_mass)
    if upper <= lower:
        raise ValueError("Known airflow and purge do not leave positive core airflows.")

    def residual(purge):
        _, _, tso, wso = _inlets(known_s, known_e, points, supply_mass, exhaust_out_mass - purge, purge, effectiveness)
        if tso <= -273.15 or wso < 0:
            raise ValueError("The recovered purge state has an invalid temperature or humidity ratio.")
        specific_volume = psy.GetMoistAirVolume(tso, wso, pressure * 1000)
        return purge * specific_volume - volume

    # Include points near both limits so small purge allowances do not become
    # dependent on an arbitrary coarse scan spacing.
    fractions = sorted({0, 1 - 1e-12, *[i / 256 for i in range(1, 256)],
                        *[10.0 ** -i for i in range(1, 13)], *[1 - 10.0 ** -i for i in range(1, 13)]})
    roots, previous = [], None
    tolerance = max(math.ulp(volume) * 16, volume * 1e-10)
    for fraction in fractions:
        point = lower + (upper - lower) * fraction
        try:
            value = residual(point)
        except ValueError:
            previous = None
            continue
        if abs(value) <= tolerance:
            roots.append(point)
        if previous is not None and value * previous[1] < 0:
            left, left_value = previous
            right = point
            for _ in range(160):
                middle = (left + right) / 2
                middle_value = residual(middle)
                if abs(middle_value) <= tolerance:
                    roots.append(middle)
                    break
                if middle_value * left_value <= 0:
                    right = middle
                else:
                    left, left_value = middle, middle_value
        previous = (point, value)
    unique = []
    for value in roots:
        if not any(math.isclose(value, old, rel_tol=1e-6, abs_tol=1e-10) for old in unique):
            unique.append(value)
    if len(unique) != 1:
        raise ValueError("Known wheel stations and actual purge airflow do not determine a unique physical solution. Check airflow and purge or select a different known station.")
    return unique[0]


def solve_wheel(known_s, known_e, points, supply_volume, exhaust_volume, pressure, wheel_type, effectiveness, purge_inputs):
    """Return a validated forward calculation using the recovered inlet states."""
    selected_s_mass = supply_volume / known_s["specific_volume"]
    selected_e_mass = exhaust_volume / known_e["specific_volume"]
    if points == {"supply": "inlet", "exhaust": "inlet"}:
        supply, exhaust = known_s, known_e
        mass_s, mass_e = selected_s_mass, selected_e_mass
    else:
        if "purge_volume_flow" in purge_inputs and purge_inputs["purge_volume_flow"] > 0:
            volume = purge_inputs["purge_volume_flow"]
            if points["supply"] == "outlet":
                purge = volume / known_s["specific_volume"]
            else:
                purge = _purge_mass_roots(known_s, known_e, points, selected_s_mass, selected_e_mass, volume, pressure, effectiveness)
            mass_s = selected_s_mass + purge if points["supply"] == "outlet" else selected_s_mass
            mass_e = selected_e_mass - purge if points["exhaust"] == "outlet" else selected_e_mass
        else:
            fraction = purge_inputs.get("purge_fraction", 0)
            mass_s = selected_s_mass / (1 - fraction) if points["supply"] == "outlet" else selected_s_mass
            purge = mass_s * fraction
            mass_e = selected_e_mass - purge if points["exhaust"] == "outlet" else selected_e_mass
        supply_input, exhaust_input, _, _ = _inlets(known_s, known_e, points, mass_s, mass_e, purge, effectiveness)
        try:
            supply = calculate_state(supply_input, pressure_pa=pressure * 1000)
            exhaust = calculate_state(exhaust_input, pressure_pa=pressure * 1000)
        except ValueError as error:
            raise ValueError(f"The selected wheel conditions imply invalid inlet states: {error}") from error
    result = simulate_process({
        "initial": {"label": "Outside air", "dry_bulb": supply["dry_bulb"], "humidity_ratio": supply["humidity_ratio"]},
        "steps": [{"kind": "wheel", "wheel_type": wheel_type,
                   "exhaust": {"label": "Return air", "dry_bulb": exhaust["dry_bulb"], "humidity_ratio": exhaust["humidity_ratio"]},
                   "exhaust_flow_ratio": mass_e / mass_s, **effectiveness, **purge_inputs}],
        "pressure": pressure, "dry_air_mass_flow": mass_s,
    })
    wheel = result["segments"][0]["wheel"]
    calculated_s = result["states"][0 if points["supply"] == "inlet" else 1]
    calculated_e = wheel["exhaust_inlet" if points["exhaust"] == "inlet" else "exhaust_outlet"]
    for expected, actual in ((known_s, calculated_s), (known_e, calculated_e)):
        if not math.isclose(expected["dry_bulb"], actual["dry_bulb"], abs_tol=1e-6) or not math.isclose(expected["humidity_ratio"], actual["humidity_ratio"], abs_tol=1e-9):
            raise ValueError("The recovered wheel states do not reproduce the selected known conditions. Check effectiveness, airflow and purge.")
    return result

"""Equipment-shaped process diagrams shared by the website, exports and MCP.

The engine is the sole source of air states and transfer rates. Diagrams only
format solved values and show the balance equations used by that engine.
"""
from __future__ import annotations

import math
import re
import textwrap
from copy import deepcopy
from xml.sax.saxutils import escape

from .engine import BTU_PER_LB_TO_J_PER_KG, CFM_PER_M3_S, LB_PER_KG, unit_labels

WIDTH = 1120
INDIGO = "#3F31DE"
TEAL = "#0E7490"
INK = "#1E1A4D"
MUTED = "#64748B"
BORDER = "#E2E8F0"
PURGE = "#B45309"
MIXED = "#6D28D9"


def _clean(value):
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", "�", str(value)).replace("\u2014", ": ")


def _num(value, places=2):
    if value is None:
        return "Flow required"
    if value == 0:
        return "0"
    # Retain real small flows, rates and effectiveness ratios. Rounding an
    # allowed ratio to zero would put a false zero divisor in the equations.
    # Scientific notation also keeps maximum supported flow/load values from
    # overflowing the fixed geometry in reports and presentation slides.
    if abs(value) < 10 ** -places or abs(value) >= 10_000_000:
        return f"{value:.3e}"
    return f"{value:,.{places}f}".rstrip("0").rstrip(".") if places else f"{value:,.0f}"


def _difference(left, right, places=2):
    """Keep subtraction meaningful when the displayed operands nearly cancel."""
    difference = left - right
    rounded_difference = round(left, places) - round(right, places)
    if difference and abs(rounded_difference - difference) > abs(difference) * .05:
        return _num(difference, places + 2)
    return f'{_num(left, places)} − {_num(right, places)}'


def _text(x, y, value, size=16, color=INK, weight=400, **attrs):
    extra = " ".join(f'{key.replace("_", "-")}="{escape(str(value))}"' for key, value in attrs.items())
    # Inter has no Greek subscript beta glyph. Use a real Latin subscript b
    # for stream B instead of relying on the renderer's host font fallback.
    content = escape(_clean(value)).replace("ᵦ", '<tspan baseline-shift="sub" font-size="75%">b</tspan>')
    return f'<text x="{x}" y="{y}" font-size="{size}" fill="{color}" font-weight="{weight}" {extra}>{content}</text>'


def _rect(x, y, width, height, fill="white", stroke=BORDER, radius=8):
    return f'<rect x="{x}" y="{y}" width="{width}" height="{height}" rx="{radius}" fill="{fill}" stroke="{stroke}"/>'


def _line(x1, y1, x2, y2, color=BORDER, width=1, **attrs):
    extra = " ".join(f'{key.replace("_", "-")}="{value}"' for key, value in attrs.items())
    return f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="{width}" {extra}/>'


def _arrow(x1, y, x2, color=INDIGO, width=4):
    sign = 1 if x2 > x1 else -1
    return (_line(x1, y, x2 - sign * 10, y, color, width, stroke_linecap="round")
            + f'<path d="M{x2},{y} l{-sign * 12},-7 v14 z" fill="{color}"/>')


def _humidity(units):
    return (7000, "grains/lb") if units["system"] == "IP" else (1000, "g/kg")


def _stream(identifier, label, role, state, mass, volume_flow=None):
    stream = {"id": identifier, "label": label, "role": role, "state": dict(state), "mass_flow": mass}
    if volume_flow is not None:
        stream["volume_flow"] = volume_flow
    return stream


def _stream_card(stream, x, y, units, color=INDIGO):
    state = stream["state"]
    scale, moisture_unit = _humidity(units)
    mass = stream["mass_flow"]
    label = stream["label"]
    name = _clean(state.get("label", label))
    short_name = name if len(name) <= 29 else name[:28] + "…"
    label_width = sum(.98 if c in "MW@" else .32 if c in " il.,!" else .64 for c in short_name) * 11
    label_fit = {"textLength": 212, "lengthAdjust": "spacingAndGlyphs"} if label_width > 212 else {}
    mass_text = "Airflow not supplied" if mass is None else f'{_num(mass)} {units["mass_flow"]}'
    volume = stream.get("volume_flow")
    flow_text = (_text(x + 18, y + 126, f'{_num(volume)} {"CFM" if units["system"] == "IP" else "m³/s"} actual', 12, color)
                 + _text(x + 18, y + 146, mass_text, 11, MUTED)) if volume is not None else _text(x + 18, y + 140, mass_text, 12, MUTED)
    return (f'<g class="process-stream" data-stream="{escape(stream["id"])}"><title>{escape(name)}</title>'
            + _rect(x, y + 3, 248, 154, "#F1F5F9", "none")
            + _rect(x, y, 248, 154)
            + _rect(x, y, 4, 154, color, color, 2)
            + _text(x + 18, y + 22, label.upper(), 11, color, 600, letter_spacing=".7")
            + _text(x + 18, y + 39, short_name, 11, MUTED, **label_fit)
            + _text(x + 18, y + 68, f'{_num(state["dry_bulb"])} {units["temperature"]}', 26, INK, 600)
            + _text(x + 230, y + 68, f'{_num(state["relative_humidity"])}% RH', 13, MUTED, text_anchor="end")
            + _text(x + 18, y + 91, f'W  {_num(state["humidity_ratio"] * scale)} {moisture_unit}', 13)
            + _text(x + 18, y + 112, f'h   {_num(state["enthalpy"])} {units["enthalpy"]}', 13)
            + flow_text + '</g>')


def _metric(key, label, value, unit):
    return {"key": key, "label": label, "value": value, "unit": unit}


def _equation(label, formula, substitution):
    return {"label": label, "formula": formula, "substitution": substitution}


def _heat_equation(result, a, b, segment, label="Air-side heat transfer"):
    mass = segment.get("dry_air_mass_flow", result.get("dry_air_mass_flow"))
    factor = 60 if result["units"]["system"] == "IP" else 1
    suffix = " × 60" if factor == 60 else ""
    formula = f'Q = m × (h₂ − h₁){suffix}'
    if mass is None:
        substitution = f'Δh = {_difference(b["enthalpy"], a["enthalpy"])} = {_num(segment["delta_enthalpy"])} {result["units"]["enthalpy"]}; supply airflow for Q.'
    else:
        substitution = f'{_num(mass)} × ({_difference(b["enthalpy"], a["enthalpy"])}){suffix} = {_num(segment["total_load"])} {result["units"]["load"]}'
    return _equation(label, formula, substitution)


def _moisture_equation(result, a, b, segment, kind):
    units = result["units"]
    scale, moisture_unit = _humidity(units)
    mass = segment.get("dry_air_mass_flow", result.get("dry_air_mass_flow"))
    seconds = 60 if units["system"] == "IP" else 3600
    sign = -1 if kind == "cooling_coil" else 1
    label = "Condensate removed" if sign == -1 else "Moisture added"
    order = "W₁ − W₂" if sign == -1 else "W₂ − W₁"
    difference = (b["humidity_ratio"] - a["humidity_ratio"]) * sign
    rate = segment["condensate_rate"] if sign == -1 else segment["water_added_rate"]
    formula = f'mᵥ = m × ({order}) × {seconds}'
    if mass is None:
        substitution = f'ΔW = {_num(difference * scale)} {moisture_unit}; supply airflow for the moisture rate.'
    else:
        substitution = f'{_num(mass)} × {_num(difference * scale)} / {scale} × {seconds} = {_num(rate)} {units["water_rate"]}'
    return _equation(label, formula, substitution)


def _wheel_data(result, segment, index):
    wheel = segment["wheel"]
    a, b = (result["states"][segment[key]] for key in ("from", "to"))
    e, f = wheel["exhaust_inlet"], wheel["exhaust_outlet"]
    core = wheel.get("exhaust_core_outlet", f)
    purge_fraction = wheel.get("purge_fraction", 0)
    has_purge = purge_fraction > 0
    units = result["units"]
    scale, moisture_unit = _humidity(units)
    ratio = wheel["exhaust_flow_ratio"]
    cp_supply = 1.006 + 1.86 * a["humidity_ratio"]
    cp_exhaust = 1.006 + 1.86 * e["humidity_ratio"]
    capacity_ratio = min(cp_supply, ratio * cp_exhaust) / cp_supply
    sensible, latent = wheel["sensible_effectiveness"], wheel["latent_effectiveness"]
    total_mode = wheel.get("effectiveness_mode") == "total"
    total = wheel.get("total_effectiveness")
    equations = [
        _equation("Supply outlet temperature", "Tₛ,out = Tₛ,in + εₛ × (Cmin / Cₛ) × (Tₑ,in − Tₛ,in)",
                  f'{_num(a["dry_bulb"])} + {_num(sensible)} × {_num(capacity_ratio, 4)} × ({_difference(e["dry_bulb"], a["dry_bulb"])}) = {_num(b["dry_bulb"])} {units["temperature"]}'),
        _equation("Supply outlet humidity ratio", "Wₛ,out = Wₛ,in + εₗ × min(1, r) × (Wₑ,in − Wₛ,in)",
                  f'{_num(a["humidity_ratio"] * scale)} + {_num(latent)} × {_num(min(1, ratio))} × ({_difference(e["humidity_ratio"] * scale, a["humidity_ratio"] * scale)}) = {_num(b["humidity_ratio"] * scale)} {moisture_unit}'),
        _equation("Core exhaust enthalpy" if has_purge else "Exhaust enthalpy balance",
                  f'hₑ,{"core" if has_purge else "out"} = hₑ,in − (hₛ,out − hₛ,in) / r',
                  f'{_num(e["enthalpy"])} − ({_difference(b["enthalpy"], a["enthalpy"])}) / {_num(ratio, 4)} = {_num(core["enthalpy"])} {units["enthalpy"]}'),
        _equation("Core exhaust moisture" if has_purge else "Exhaust moisture balance",
                  f'Wₑ,{"core" if has_purge else "out"} = Wₑ,in − (Wₛ,out − Wₛ,in) / r',
                  f'{_num(e["humidity_ratio"] * scale)} − ({_difference(b["humidity_ratio"] * scale, a["humidity_ratio"] * scale)}) / {_num(ratio, 4)} = {_num(core["humidity_ratio"] * scale)} {moisture_unit}'),
    ]
    if total_mode:
        equations[:2] = [
            _equation("Supply outlet enthalpy", "hₛ,out = hₛ,in + εₜ × min(1, r) × (hₑ,in − hₛ,in)",
                      f'{_num(a["enthalpy"])} + {_num(total)} × {_num(min(1, ratio))} × ({_difference(e["enthalpy"], a["enthalpy"])}) = {_num(b["enthalpy"])} {units["enthalpy"]}'),
            _equation("Supply humidity ratio (assumed εₗ = εₜ)", "Wₛ,out = Wₛ,in + εₜ × min(1, r) × (Wₑ,in − Wₛ,in)",
                      f'{_num(a["humidity_ratio"] * scale)} + {_num(total)} × {_num(min(1, ratio))} × ({_difference(e["humidity_ratio"] * scale, a["humidity_ratio"] * scale)}) = {_num(b["humidity_ratio"] * scale)} {moisture_unit}'),
        ]
    supply_mass = wheel["supply_dry_air_mass_flow"]
    exhaust_mass = wheel["exhaust_dry_air_mass_flow"]
    supply_outlet_mass = wheel.get("supply_outlet_dry_air_mass_flow", supply_mass)
    exhaust_outlet_mass = wheel.get("exhaust_outlet_dry_air_mass_flow", exhaust_mass)
    volume_unit = "CFM" if units["system"] == "IP" else "m³/s"
    metrics = [_metric("sensible_effectiveness", "Sensible efficiency εₛ", sensible * 100, "%"),
               _metric("latent_effectiveness", "Latent efficiency εₗ", latent * 100, "%"),
               _metric("total_load", "Gross core recovery" if has_purge else "Supply heat transfer", wheel["total_load"], units["load"]),
               _metric("delivered_total_load", "Delivered recovery", wheel["delivered_total_load"], units["load"]) if has_purge else
               _metric("moisture_transfer_rate", "Supply vapor transfer", wheel["moisture_transfer_rate"], units["water_rate"])]
    if total_mode:
        metrics[:2] = [_metric("total_effectiveness", "Total effectiveness εₜ", total * 100, "%")]
    if has_purge:
        equations.extend([
            _equation("Exhaust enthalpy after purge mixing", "hₑ,out = (r × hₑ,core + p × hₛ,out) / (r + p)",
                      f'({_num(ratio, 4)} × {_num(core["enthalpy"])} + {_num(purge_fraction, 4)} × {_num(b["enthalpy"])}) / {_num(ratio + purge_fraction, 4)} = {_num(f["enthalpy"])} {units["enthalpy"]}'),
            _equation("Exhaust moisture after purge mixing", "Wₑ,out = (r × Wₑ,core + p × Wₛ,out) / (r + p)",
                      f'({_num(ratio, 4)} × {_num(core["humidity_ratio"] * scale)} + {_num(purge_fraction, 4)} × {_num(b["humidity_ratio"] * scale)}) / {_num(ratio + purge_fraction, 4)} = {_num(f["humidity_ratio"] * scale)} {moisture_unit}'),
            _equation("Purge diverted at the supply outlet", "mₚ = p × mₛ; Vₚ = mₚ × vₛ,out",
                      f'{_num(purge_fraction, 4)} × {_num(supply_mass)} = {_num(wheel["purge_dry_air_mass_flow"])} {units["mass_flow"]}; Vₚ = {_num(wheel["purge_volume_flow"])} {volume_unit}'),
            _equation("Recovery delivered with the remaining supply", "Qdelivered = (1 − p) × Qcore",
                      f'(1 − {_num(purge_fraction, 4)}) × {_num(wheel["total_load"])} = {_num(wheel["delivered_total_load"])} {units["load"]}'),
        ])

    def stream(identifier, label, role, state, mass):
        return _stream(identifier, label, role, state, mass, mass * state["specific_volume"] if mass is not None else None)

    return {"id": f"process-{index + 1}", "kind": "wheel", "title": "Enthalpy recovery wheel" if wheel["wheel_type"] == "enthalpy" else "Dry sensible wheel",
            "subtitle": f'r = exhaust / supply dry-air mass = {_num(ratio, 4)}',
            "description": "Outside air flows to the supply outlet. Return inlet air flows separately to the exhaust outlet in the opposite direction. The rotor transfers heat" + (" and water vapor" if wheel["wheel_type"] == "enthalpy" else " only") + (". Purge air is diverted from supply to exhaust after recovery." if has_purge else ". The air streams do not mix in this model.") + (" Total mode assumes moisture effectiveness equals total effectiveness to estimate both outlet states." if total_mode else ""),
            "wheel_type": wheel["wheel_type"], "width": WIDTH, "height": 1068 if has_purge else 774,
            "streams": [stream("supply_inlet", "Outside air (OA)", "inlet", a, supply_mass),
                        stream("supply_outlet", "Supply outlet (SA)", "outlet", b, supply_outlet_mass),
                        stream("exhaust_inlet", "Return air inlet (RA)", "inlet", e, exhaust_mass),
                        stream("exhaust_outlet", "Exhaust outlet (EA)", "outlet", f, exhaust_outlet_mass)],
            "purge": {"fraction": purge_fraction, "mass_flow": wheel.get("purge_dry_air_mass_flow", 0),
                      "volume_flow": wheel.get("purge_volume_flow", 0), "volume_unit": volume_unit},
            "metrics": metrics,
            "equations": equations,
            "note": (("Total mode: εₗ = εₜ assumed · Temperature from h and W · Heat sign: + into supply · "
                      + ("Purge: supply → exhaust after core; additional purge-sector exchange not modeled" if has_purge else "Exhaust heat and vapor transfer = −supply transfer")) if total_mode else
                     "Purge: supply → exhaust after core · Delivered recovery: purge excluded · Additional purge-sector exchange / leakage: not modeled · C = dry-air mass flow × moist-air heat capacity · Heat sign: + into supply"
                     if has_purge else "C = dry-air mass flow × moist-air heat capacity · Transfer sign: + into supply · Exhaust transfer = −supply transfer · Moisture transfer: water vapor"),
            "units": units}


def _mixing_data(result):
    a, b, c = result["states"]
    mix = result["mixing"]
    fraction, other = mix["fraction_a"], mix["fraction_b"]
    mass = result.get("dry_air_mass_flow")
    units = result["units"]
    scale, moisture_unit = _humidity(units)
    return {"id": "process-1", "kind": "mixing", "title": "Adiabatic air mixing", "subtitle": "Stream A + Stream B → Mixed air",
            "description": "Stream A and Stream B enter separately and merge into Mixed air. The dry-air mass fractions weight the enthalpy and humidity ratio balances.",
            "width": WIDTH, "height": 674,
            "streams": [_stream("stream_a", "Stream A inlet", "inlet", a, mass * fraction if mass is not None else None),
                        _stream("stream_b", "Stream B inlet", "inlet", b, mass * other if mass is not None else None),
                        _stream("mixed", "Mixed air outlet", "outlet", c, mass)],
            "metrics": [_metric("fraction_a", "Stream A dry-air share", fraction * 100, "%"),
                        _metric("fraction_b", "Stream B dry-air share", other * 100, "%"),
                        _metric("dry_air_mass_flow", "Mixed dry-air flow", mass, units["mass_flow"])],
            "equations": [
                _equation("Conserved enthalpy", "hₘ = fₐ × hₐ + (1 − fₐ) × hᵦ", f'{_num(fraction, 4)} × {_num(a["enthalpy"])} + {_num(other, 4)} × {_num(b["enthalpy"])} = {_num(c["enthalpy"])} {units["enthalpy"]}'),
                _equation("Conserved water vapor", "Wₘ = fₐ × Wₐ + (1 − fₐ) × Wᵦ", f'{_num(fraction, 4)} × {_num(a["humidity_ratio"] * scale)} + {_num(other, 4)} × {_num(b["humidity_ratio"] * scale)} = {_num(c["humidity_ratio"] * scale)} {moisture_unit}'),
            ], "note": "Fractions: dry-air mass basis · Conserved: dry air, water vapor, enthalpy", "units": units}


def _ordinary_data(result, segment, index, step):
    a, b = (result["states"][segment[key]] for key in ("from", "to"))
    kind = step.get("kind", "connection")
    units = result["units"]
    scale, moisture_unit = _humidity(units)
    mass = segment.get("dry_air_mass_flow", result.get("dry_air_mass_flow"))
    heating = b["dry_bulb"] >= a["dry_bulb"]
    temperature_changed = abs(b["dry_bulb"] - a["dry_bulb"]) > 1e-8
    moisture_removed = a["humidity_ratio"] - b["humidity_ratio"] > 1e-9
    hot_gas_reheat = kind == "sensible" and step.get("heat_source") == "hot_gas_reheat"
    titles = {"sensible": "Sensible heating" if heating else "Sensible cooling", "cooling_coil": "Cooling and dehumidification", "evaporative": "Direct evaporative cooling", "humidification": "Isothermal humidification", "connection": "Air-state process balance"}
    subtitles = {"sensible": "Constant humidity ratio", "cooling_coil": "Cooling coil · Condensate removal", "evaporative": "Constant moist-air enthalpy", "humidification": "Constant dry-bulb temperature", "connection": "Specified inlet and outlet states"}
    if hot_gas_reheat:
        titles["sensible"] = "Hot gas reheat"
        subtitles["sensible"] = "Recovered refrigerant heat · Constant humidity ratio"
    if kind == "cooling_coil" and not moisture_removed:
        titles[kind] = "Cooling coil"
        subtitles[kind] = "Constant humidity ratio · Condensate: 0"
    if kind == "cooling_coil" and not temperature_changed:
        subtitles[kind] = "Constant dry-bulb temperature · Condensate removal" if moisture_removed else "ΔT = 0 · ΔW = 0"
    if kind == "sensible" and not temperature_changed and not hot_gas_reheat:
        titles[kind] = "Sensible treatment"
        subtitles[kind] = "ΔT = 0 · ΔW = 0"
    equations = [_heat_equation(result, a, b, segment)]
    metrics = [_metric("total_load", "Air-side heat transfer", segment["total_load"], units["load"]),
               _metric("dry_bulb_change", "Temperature change", b["dry_bulb"] - a["dry_bulb"], f'Δ{units["temperature"]}'),
               _metric("delta_humidity_ratio", "Humidity-ratio change", segment["delta_humidity_ratio"] * scale, moisture_unit)]
    note = "Heat sign: + into air · Enthalpy reference: PsychroLib SI"
    if kind == "sensible":
        equations.append(_equation("Moisture stays constant", "W₂ = W₁", f'{_num(b["humidity_ratio"] * scale)} = {_num(a["humidity_ratio"] * scale)} {moisture_unit}'))
        if hot_gas_reheat:
            note = "Load: air-side reheat · Available refrigerant heat / compressor performance: not modeled"
    elif kind in ("cooling_coil", "humidification"):
        equations.append(_moisture_equation(result, a, b, segment, kind))
        if kind == "cooling_coil":
            metrics[2] = _metric("condensate_rate", "Condensate removed", segment["condensate_rate"], units["water_rate"])
            note = "Coil model: specified outlet · Bypass factor: not modeled · Condensate liquid enthalpy: excluded"
        else:
            metrics[1] = _metric("water_added_rate", "Water added", segment["water_added_rate"], units["water_rate"])
            note = "Process: isothermal vapor addition · External heat: temperature control · Steam injection: not modeled"
    elif kind == "evaporative":
        efficiency = step["efficiency"]
        metrics[1] = _metric("efficiency", "Evaporative efficiency ε", efficiency * 100, "%")
        equations = [_equation("Constant moist-air enthalpy", "h₂ = h₁", f'{_num(b["enthalpy"])} = {_num(a["enthalpy"])} {units["enthalpy"]}')]
        if efficiency > 0:
            saturation = a["dry_bulb"] - (a["dry_bulb"] - b["dry_bulb"]) / efficiency
            substitution = f'{_num(a["dry_bulb"])} − {_num(efficiency)} × ({_difference(a["dry_bulb"], saturation)}) = {_num(b["dry_bulb"])} {units["temperature"]}'
        else:
            substitution = f'ε = 0: T₂ = T₁ = {_num(b["dry_bulb"])} {units["temperature"]}'
        equations.append(_equation("Approach to adiabatic saturation", "T₂ = T₁ − ε × (T₁ − Tₐₛ)", substitution))
        note = "Tₐₛ: saturation temperature at inlet enthalpy and pressure · Liquid-water sensible enthalpy: excluded"
    else:
        equations.append(_equation("Water-vapor difference", "ΔW = W₂ − W₁", f'{_difference(b["humidity_ratio"] * scale, a["humidity_ratio"] * scale)} = {_num(segment["delta_humidity_ratio"] * scale)} {moisture_unit}'))
        note = "Model: specified air states · Equipment: unspecified"
    return {"id": f"process-{index + 1}", "kind": kind, "title": titles[kind], "subtitle": subtitles[kind],
            **({"heat_source": "hot_gas_reheat"} if hot_gas_reheat else {}),
            "width": WIDTH, "height": 600, "heating": heating,
            "temperature_changed": temperature_changed, "moisture_removed": moisture_removed,
            "description": subtitles[kind],
            "streams": [_stream("inlet", "Entering air", "inlet", a, mass), _stream("outlet", "Leaving air", "outlet", b, mass)],
            "metrics": metrics, "equations": equations, "note": note, "units": units}


def _wheel_equipment(diagram):
    identifier, wheel_type = diagram["id"], diagram["wheel_type"]
    cx, cy, radius = 560, 267, 122
    parts = [f'<g class="process-wheel">',
             _rect(276, 157, 568, 54, "#EEECFF", "none", 0),
             _rect(276, 333, 568, 54, "#E8F5F7", "none", 0),
             _line(300, 267, 820, 267, "#CBD5E1", 1, stroke_dasharray="4 5"),
             _arrow(276, 184, 844, INDIGO), _arrow(844, 360, 276, TEAL),
             f'<circle cx="{cx + 5}" cy="{cy + 3}" r="{radius + 8}" fill="#CBD3DF"/>',
             f'<circle cx="{cx}" cy="{cy}" r="{radius + 8}" fill="#F8FAFC" stroke="{BORDER}" stroke-width="2"/>',
             f'<circle cx="{cx}" cy="{cy}" r="{radius}" fill="#F5F4FF" stroke="{INDIGO}" stroke-width="3"/>',
             f'<defs><clipPath id="{identifier}-rotor"><circle cx="{cx}" cy="{cy}" r="{radius - 5}"/></clipPath></defs>',
             f'<g clip-path="url(#{identifier}-rotor)">', _rect(cx - radius, cy - radius, radius * 2, radius, "#E9E7FF", "none", 0),
             _rect(cx - radius, cy, radius * 2, radius, "#DFF3F5", "none", 0), '<g class="process-wheel-rotor">']
    for degrees in range(0, 360, 10):
        angle = math.radians(degrees)
        x, y = cx + radius * math.cos(angle), cy + radius * math.sin(angle)
        parts.append(_line(cx, cy, round(x, 2), round(y, 2), "#C3C4E4", 1))
    parts.extend(['</g>', _arrow(478, 184, 642, INDIGO, 5), _arrow(632, 360, 490, TEAL, 5), '</g>',
                  _line(434, cy, 686, cy, "white", 6),
                  f'<circle cx="{cx}" cy="{cy}" r="31" fill="white" stroke="{INDIGO}" stroke-width="2"/>',
                  f'<circle cx="{cx}" cy="{cy}" r="8" fill="{INDIGO}"/>',
                  '<path d="M542 259 A20 20 0 0 1 574 252" fill="none" stroke="#3F31DE" stroke-width="2"/>',
                  '<path d="M575 246 L576 256 L566 255" fill="none" stroke="#3F31DE" stroke-width="2"/>',
                  _text(350, 242, 'Supply air', 11, INDIGO, 500, text_anchor='middle'),

                  _text(560, 418, 'Heat + vapor exchange' if wheel_type == 'enthalpy' else 'Sensible heat exchange', 12, MUTED, 500, text_anchor='middle'),
                  '</g>'])
    supply_in, supply_out = (stream['state'] for stream in diagram['streams'][:2])
    for x, key, label, color in [(738, 'dry_bulb', 'HEAT', PURGE), (802, 'humidity_ratio', 'VAPOR', TEAL)]:
        change = supply_out[key] - supply_in[key]
        if key == 'humidity_ratio' and wheel_type == 'dry':
            continue
        parts.append(_text(x, 242, label, 9, color, 600, text_anchor='middle', letter_spacing='.5'))
        if abs(change) < 1e-10:
            parts.append(_text(x, 282, '0', 16, MUTED, 500, text_anchor='middle'))
        else:
            end, start = (255, 308) if change > 0 else (308, 255)
            sign = 1 if end > start else -1
            parts.extend([_line(x, start, x, end - sign * 6, color, 2, stroke_dasharray='4 3'),
                          f'<path d="M{x} {end} l-5 {-sign * 8} h10 z" fill="{color}"/>'])
    return ''.join(parts)


def _purge_branch(diagram):
    purge = diagram["purge"]
    path = "M776 184 V348 C792 348 792 372 776 372 V450 H322 V370"
    label = f'Purge to exhaust: {_num(purge["volume_flow"])} {purge["volume_unit"]} ({_num(purge["fraction"] * 100)}%)'
    return (f'<g class="process-purge"><title>{escape(label)} at the supply outlet</title>'
            + f'<path d="{path}" fill="none" stroke="white" stroke-width="9"/>'
            + f'<path d="{path}" fill="none" stroke="{PURGE}" stroke-width="3" stroke-linejoin="round"/>'
            + f'<circle cx="776" cy="184" r="5" fill="{PURGE}"/>'
            + f'<path d="M322 360 l-6 12 h12 z" fill="{PURGE}"/>'
            + _text(560, 476, label, 14, PURGE, 600, text_anchor="middle")
            + _text(560, 496, f'{_num(purge["mass_flow"])} {diagram["units"]["mass_flow"]} diverted from supply', 12, MUTED, text_anchor="middle")
            + '</g>')


def _ordinary_color(diagram):
    kind = diagram["kind"]
    return PURGE if kind == "sensible" and diagram["heating"] else INDIGO if kind in ("humidification", "connection") else TEAL


def _ordinary_equipment(diagram):
    kind = diagram["kind"]
    color = _ordinary_color(diagram)
    parts = [_rect(276, 222, 568, 44, "#F0EFFB", "none", 0),
             _rect(420, 153, 280, 186, "#E9EDF2", "none", 8),
             _rect(420, 150, 280, 186, "#F8FAFC", BORDER, 8),
             _line(421, 181, 699, 181, BORDER), _line(421, 304, 699, 304, BORDER),
             _arrow(276, 244, 418, INDIGO), _arrow(702, 244, 844, color),
             _text(347, 208, "AIR IN", 10, INDIGO, 600, text_anchor="middle", letter_spacing="1"),
             _text(773, 208, "AIR OUT", 10, color, 600, text_anchor="middle", letter_spacing="1")]
    if kind in ("sensible", "cooling_coil"):
        parts.extend([_rect(484, 166, 152, 155, "#FFF7ED" if color == "#B45309" else "#E5F2F7", "none", 3)])
        for x in range(492, 635, 12):
            parts.append(_line(x, 173, x, 313, "#F5D4A6" if color == "#B45309" else "#C0D9E4", 2))
        parts.append(f'<path d="M500 174 H607 Q620 174 620 187 V200 Q620 212 607 212 H513 Q500 212 500 225 V239 Q500 251 513 251 H607 Q620 251 620 264 V277 Q620 290 607 290 H500" stroke="{color}" stroke-width="6" fill="none" stroke-linecap="round"/>')
        if kind == "cooling_coil":
            parts.extend([_text(560, 128, 'Heat removed from air' if diagram['temperature_changed'] or diagram['moisture_removed'] else 'No heat removed', 12, TEAL, 500, text_anchor='middle'),
                          '<path d="M547 150 V137 M547 137 l-5 6 m5 -6 l5 6 M573 150 V137 M573 137 l-5 6 m5 -6 l5 6" fill="none" stroke="#0E7490" stroke-width="2"/>' if diagram['temperature_changed'] or diagram['moisture_removed'] else '',
                          '<path d="M485 338 H634 L619 352 H500 Z" fill="#E5F2F7" stroke="#0E7490" stroke-width="2"/>',
                          '<path d="M560 352 V367 H590" fill="none" stroke="#0E7490" stroke-width="3"/>', _text(600, 371, "Condensate" if diagram["moisture_removed"] else "No condensate", 12, TEAL)])
        else:
            hot_gas_reheat = diagram.get("heat_source") == "hot_gas_reheat"
            if hot_gas_reheat:
                parts.extend([_line(500, 174, 500, 132, color, 4),
                              _line(500, 290, 466, 290, color, 4), _line(466, 290, 466, 132, color, 4),
                              _text(560, 118, "Refrigerant heat recovery", 12, color, 500, text_anchor="middle")])
            else:
                parts.extend([_text(560, 127, ('Heat added to air' if diagram['heating'] else 'Heat removed from air') if diagram['temperature_changed'] else 'No sensible heat change', 12, color, 500, text_anchor='middle'),
                              _text(560, 145, 'Humidity ratio stays constant', 10, MUTED, text_anchor='middle')])
            parts.append(_text(560, 366, "HGRH coil" if hot_gas_reheat else "Heating coil" if diagram["heating"] else "Sensible cooling coil", 14, color, 500, text_anchor="middle"))
    elif kind == "evaporative":
        parts.append(_rect(492, 169, 136, 149, "#DFF3F5", TEAL, 3))
        for x in range(500, 625, 14):
            parts.append(f'<path d="M{x},174 l8,17 l-8,17 l8,17 l-8,17 l8,17 l-8,17 l8,17 l-8,17" fill="none" stroke="#79BCC7" stroke-width="2"/>')
        for x in range(505, 625, 28):
            parts.append(f'<path d="M{x} 163 v11 m-3 -4 l3 4 l3 -4" fill="none" stroke="{TEAL}" stroke-width="1.5"/>')
        parts.extend([_line(493, 159, 628, 159, TEAL, 5), _line(560, 127, 560, 159, TEAL, 3),
                      _text(575, 136, "Water", 12, TEAL), _text(560, 366, "Cooler air · More water vapor" if diagram["temperature_changed"] else "No evaporative change", 12, TEAL, 500, text_anchor="middle")])
    elif kind == "humidification":
        parts.extend([_text(560, 129, "External heat holds temperature", 12, PURGE, 500, text_anchor="middle"),
                      _text(560, 147, "Dry bulb stays constant", 10, MUTED, text_anchor="middle"),
                      _line(560, 182, 560, 326, INDIGO, 6)])
        for y in range(191, 302, 27):
            parts.extend([_line(560, y, 576, y, INDIGO, 4), f'<path d="M586 {y} q10 -7 17 0 q8 7 17 0" fill="none" stroke="#A5A0E9" stroke-width="2"/>'])
        parts.extend([_line(560, 326, 560, 353, INDIGO, 3), _text(560, 374, "Water vapor + heat", 14, INDIGO, 500, text_anchor="middle")])
    else:
        parts.extend([_rect(486, 196, 148, 94, "#F5F4FF", "#C7C4ED", 6),
                      _text(560, 233, "Δh", 25, INDIGO, 500, text_anchor="middle"),
                      _text(560, 268, "ΔW", 25, INDIGO, 500, text_anchor="middle"),
                      _text(560, 366, "Specified state change", 14, MUTED, 500, text_anchor="middle")])
    return ''.join(parts)


def _mixing_equipment(diagram):
    fraction = diagram["metrics"][0]["value"] / 100
    other = 1 - fraction
    identifier = diagram["id"]
    parts = [f'<g class="process-mixing"><defs><linearGradient id="{identifier}-mix" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{INDIGO}"/><stop offset="1" stop-color="{TEAL}"/></linearGradient></defs>']
    # Branch widths show contribution, and every nonzero inlet has its own
    # arrowhead. A zero-share branch remains visible as an inactive input.
    for key, share, color, path, end, start_y in [
        ("stream_a", fraction, INDIGO, "M276 184 H372 Q404 184 435 216 L519 258", "M519 258 l-15 -16 l-9 18 z", 184),
        ("stream_b", other, TEAL, "M276 360 H372 Q404 360 435 328 L519 286", "M519 286 l-24 -2 l9 18 z", 360),
    ]:
        width = 14 + 30 * share
        parts.extend([f'<g class="process-flow-branch" data-stream="{key}" data-fraction="{share}">',
                      f'<path d="{path}" stroke="{BORDER}" stroke-width="{width + 12}" stroke-linecap="round" fill="none"/>',
                      f'<path d="{path}" stroke="{color}" stroke-opacity="{.12 if share else .04}" stroke-width="{width + 8}" stroke-linecap="round" fill="none"/>',
                      f'<path d="{path}" stroke="{color if share else MUTED}" stroke-width="3" stroke-dasharray="{ "none" if share else "5 6"}" fill="none"/>'])
        if share:
            parts.extend([_arrow(294, start_y, 354, color, 3), f'<path d="{end}" fill="{color}"/>'])
        parts.extend([_text(350, start_y - 36 if key == "stream_a" else start_y + 42,
                            f'{"A" if key == "stream_a" else "B"} · {_num(share * 100)}% dry-air mass', 12, color, 600, text_anchor="middle"), '</g>'])
    parts.extend([_rect(510, 210, 180, 124, "#FAF9FF", "#C7C4ED"),
                  _rect(510, 210, 180, 5, f'url(#{identifier}-mix)', "none", 0),
                  _text(600, 246, "MIXING CHAMBER", 11, MIXED, 600, text_anchor="middle", letter_spacing=".8"),
                  _text(600, 278, "A + B → M", 24, INK, 600, text_anchor="middle"),
                  _text(600, 309, "mₘ = mₐ + mᵦ", 16, MUTED, 500, text_anchor="middle"),
                  _rect(690, 249, 154, 46, "#F1EBFF", "none", 0), _arrow(698, 272, 844, MIXED, 5),
                  _text(767, 229, "ONE MIXED STREAM", 10, MIXED, 600, text_anchor="middle", letter_spacing=".5"),
                  _text(600, 371, "No heat or moisture added", 12, MUTED, 500, text_anchor="middle"),
                  _text(600, 392, "Enthalpy + water vapor conserved", 11, MUTED, text_anchor="middle"), '</g>'])
    return ''.join(parts)


def _metrics_svg(metrics, y):
    parts = []
    gap = 12
    width = (WIDTH - 56 - gap * (len(metrics) - 1)) / len(metrics)
    for index, metric in enumerate(metrics):
        x = 28 + index * (width + gap)
        parts.extend([_rect(x, y, width, 72, "#F8FAFC", "none"),
                      _text(x + 16, y + 23, metric["label"], 12, MUTED, 500)])
        value = _num(metric["value"])
        if metric["value"] is not None:
            value += f' {metric["unit"]}'
        parts.append(_text(x + 16, y + 53, value, 20 if len(value) < 25 else 16, INK, 600))
    return ''.join(parts)


def _equations_svg(equations, y):
    parts = []
    for index, equation in enumerate(equations):
        x = 28 + (index % 2) * 544
        top = y + (index // 2) * 100
        parts.extend([_line(x, top, x + 520, top), _text(x, top + 24, equation["label"], 12, MUTED, 600)])
        formula_lines = textwrap.wrap(equation["formula"], 67)
        for row, line in enumerate(formula_lines):
            parts.append(_text(x, top + 46 + row * 18, line, 15, INK, 500))
        substitution_lines = textwrap.wrap(equation["substitution"], 70)
        for row, line in enumerate(substitution_lines):
            parts.append(_text(x, top + 70 + (len(formula_lines) - 1) * 18 + row * 18, line, 13, INDIGO))
    return ''.join(parts)


def _svg(diagram):
    width, height = diagram["width"], diagram["height"]
    units, kind, streams = diagram["units"], diagram["kind"], diagram["streams"]
    identifier = diagram["id"]
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-labelledby="{identifier}-title {identifier}-description" class="process-diagram-svg">',
             f'<title id="{identifier}-title">{escape(diagram["title"])}</title>',
             f'<desc id="{identifier}-description">{escape(diagram.get("description", diagram["subtitle"]))}. {escape(diagram["note"])}</desc>',
             '<g font-family="Inter, Arial, sans-serif">', _rect(.5, .5, width - 1, height - 1),
             _text(28, 40, diagram["title"], 25, INK, 600), _text(28, 67, diagram["subtitle"], 14, MUTED),
             _line(28, 88, 1092, 88)]
    if kind == "wheel":
        parts.extend([_arrow(276, 184, 844, INDIGO), _arrow(844, 360, 276, TEAL), _wheel_equipment(diagram),
                      _stream_card(streams[0], 28, 110, units), _stream_card(streams[1], 844, 110, units),
                      _stream_card(streams[2], 844, 286, units, TEAL), _stream_card(streams[3], 28, 286, units, TEAL),
                      _text(560, 126, "SUPPLY →", 11, INDIGO, 600, text_anchor="middle", letter_spacing="1"),
                      _text(766, 405, "RETURN AIR IN", 10, TEAL, 600, text_anchor="middle", letter_spacing=".5"),
                      _text(350, 405, "EXHAUST AIR OUT", 10, TEAL, 600, text_anchor="middle", letter_spacing=".5")])
        metric_y, equation_y = 450, 542
        if diagram.get("purge", {}).get("fraction", 0) > 0:
            parts.append(_purge_branch(diagram))
            metric_y, equation_y = 512, 604
    elif kind == "mixing":
        parts.extend([_mixing_equipment(diagram), _stream_card(streams[0], 28, 110, units),
                      _stream_card(streams[1], 28, 286, units, TEAL), _stream_card(streams[2], 844, 195, units, MIXED)])
        metric_y, equation_y = 450, 542
    else:
        parts.extend([_ordinary_equipment(diagram), _stream_card(streams[0], 28, 173, units), _stream_card(streams[1], 844, 173, units, _ordinary_color(diagram))])
        metric_y, equation_y = 388, 480
    parts.extend([_metrics_svg(diagram["metrics"], metric_y), _equations_svg(diagram["equations"], equation_y)])
    note_lines = textwrap.wrap(diagram["note"], 150)
    for index, line in enumerate(note_lines):
        parts.append(_text(28, height - 20 - (len(note_lines) - index - 1) * 15, line, 11, MUTED))
    parts.extend(['</g>', '</svg>'])
    return ''.join(parts)


def _in_units(result, unit_system):
    """Convert display values only. Never repeat or alter the solved process."""
    if unit_system is None or unit_system == result["units"]["system"]:
        return result
    if unit_system not in ("SI", "IP"):
        raise ValueError("Process diagram units must be SI or IP.")
    converted = deepcopy(result)
    to_ip = unit_system == "IP"
    enthalpy_factor = 1000 / BTU_PER_LB_TO_J_PER_KG
    factors = {"dry_air_mass_flow": LB_PER_KG * 60, "supply_dry_air_mass_flow": LB_PER_KG * 60,
               "exhaust_dry_air_mass_flow": LB_PER_KG * 60,
               "supply_outlet_dry_air_mass_flow": LB_PER_KG * 60,
               "exhaust_outlet_dry_air_mass_flow": LB_PER_KG * 60,
               "purge_dry_air_mass_flow": LB_PER_KG * 60,
               "supply_outlet_volume_flow": CFM_PER_M3_S, "exhaust_outlet_volume_flow": CFM_PER_M3_S,
               "purge_volume_flow": CFM_PER_M3_S, "enthalpy": enthalpy_factor,
               "delta_enthalpy": enthalpy_factor, "enthalpy_balance_residual": enthalpy_factor,
               "total_load": 3412.14163312794, "sensible_load": 3412.14163312794,
               "latent_load": 3412.14163312794, "exhaust_total_load": 3412.14163312794,
               "delivered_total_load": 3412.14163312794, "delivered_sensible_load": 3412.14163312794,
               "delivered_latent_load": 3412.14163312794, "purge_total_load": 3412.14163312794,
               "water_added_rate": LB_PER_KG, "condensate_rate": LB_PER_KG,
               "moisture_transfer_rate": LB_PER_KG, "exhaust_moisture_transfer_rate": LB_PER_KG,
               "delivered_moisture_transfer_rate": LB_PER_KG,
               "moisture_removed_rate": LB_PER_KG, "specific_volume": 16.01846337396014,
               "density": 1 / 16.01846337396014, "pressure": 1000 / 6894.757293168}

    def values(item):
        if isinstance(item, list):
            for value in item:
                values(value)
        elif isinstance(item, dict):
            for key, value in item.items():
                if isinstance(value, (dict, list)):
                    values(value)
                elif isinstance(value, (int, float)) and not isinstance(value, bool):
                    if key in ("dry_bulb", "wet_bulb", "dew_point", "target_dry_bulb"):
                        item[key] = value * 1.8 + 32 if to_ip else (value - 32) / 1.8
                    elif key in factors:
                        item[key] = value * factors[key] if to_ip else value / factors[key]

    # Leave SI chart geometry and original input records untouched. Only the
    # display result fields consumed by this module need boundary conversion.
    for key in ("states", "segments", "process_steps"):
        values(converted.get(key, []))
    for key in ("dry_air_mass_flow", "pressure"):
        if converted.get(key) is not None:
            converted[key] = converted[key] * factors[key] if to_ip else converted[key] / factors[key]
    if "state_dry_air_mass_flows" in converted:
        factor = factors["dry_air_mass_flow"] if to_ip else 1 / factors["dry_air_mass_flow"]
        converted["state_dry_air_mass_flows"] = [mass * factor if mass is not None else None
                                                 for mass in converted["state_dry_air_mass_flows"]]
    converted["units"] = unit_labels(unit_system)
    converted.pop("process_diagrams", None)
    return converted


def build_process_diagrams(result: dict, unit_system: str | None = None) -> list[dict]:
    """Return equipment schematics and their machine-readable equations.

    A single air state has no equipment process and returns an empty list.
    All states, flow rates and units retain the engine result's unit system.
    """
    result = _in_units(result, unit_system)
    if result.get("kind") == "mixing":
        diagrams = [_mixing_data(result)]
    else:
        diagrams = []
        steps = result.get("process_steps", [])
        for index, segment in enumerate(result.get("segments", [])):
            step = steps[index] if index < len(steps) else {}
            diagrams.append(_wheel_data(result, segment, index) if segment.get("wheel") else _ordinary_data(result, segment, index, step))
    for diagram in diagrams:
        diagram["svg"] = _svg(diagram)
    return diagrams


def render_process_svg(result: dict, unit_system: str | None = None) -> str:
    """Render all equipment steps as one standalone SVG, or '' for one state."""
    diagrams = result.get("process_diagrams") if unit_system is None else None
    if not diagrams or not all(diagram.get("svg") for diagram in diagrams):
        diagrams = build_process_diagrams(result, unit_system)
    if not diagrams:
        return ""
    if len(diagrams) == 1:
        return diagrams[0]["svg"]
    height = sum(diagram["height"] for diagram in diagrams) + 20 * (len(diagrams) - 1)
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{height}" viewBox="0 0 {WIDTH} {height}" role="img">',
             '<title>Process equations and equipment diagrams</title>', f'<rect width="{WIDTH}" height="{height}" fill="white"/>']
    y = 0
    for diagram in diagrams:
        svg = diagram["svg"].replace('<svg ', f'<svg x="0" y="{y}" ', 1)
        parts.append(svg)
        y += diagram["height"] + 20
    return ''.join(parts) + '</svg>'

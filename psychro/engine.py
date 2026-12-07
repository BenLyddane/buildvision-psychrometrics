"""Deterministic, concurrency-safe PsychroLib calculations.

PsychroLib is set to SI once at import time. All conversions happen at the
boundary; requests never mutate its process-global unit setting.
"""
from __future__ import annotations

import math
from typing import Literal

import psychrolib as psy
from pydantic import BaseModel, ConfigDict, Field, model_validator

psy.SetUnitSystem(psy.SI)

ENGINE = {
    "name": "PsychroLib",
    "version": "2.5.0",
    "calculation_version": "1.0.0",
    "reference": "ASHRAE Handbook Fundamentals (2017), chapter 1",
    "url": "https://psychrometrics.github.io/psychrolib/api_docs.html",
    "enthalpy_reference": "PsychroLib SI reference, including when displayed in IP units",
}
Units = Literal["SI", "IP"]
BTU_PER_LB_TO_J_PER_KG = 2326.0
LB_PER_KG = 2.2046226218487757
MIN_HUM_RATIO = 1e-7


class InputModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class StateInput(InputModel):
    label: str = Field(default="Air state", min_length=1, max_length=64)
    dry_bulb: float
    relative_humidity: float | None = Field(default=None, ge=0, le=100)
    wet_bulb: float | None = None
    dew_point: float | None = None
    humidity_ratio: float | None = Field(default=None, ge=0, le=0.5)
    enthalpy: float | None = None

    @model_validator(mode="after")
    def one_moisture_property(self):
        properties = (self.relative_humidity, self.wet_bulb, self.dew_point,
                      self.humidity_ratio, self.enthalpy)
        if sum(value is not None for value in properties) != 1:
            raise ValueError("Provide dry_bulb and exactly one of relative_humidity, wet_bulb, dew_point, humidity_ratio, or enthalpy.")
        return self


class ChartOptions(InputModel):
    layers: list[Literal["grid", "rh", "enthalpy", "wetbulb", "volume", "density", "dewpoint"]] = Field(
        default_factory=lambda: ["grid", "rh", "enthalpy", "wetbulb", "volume"], max_length=7,
        description="Visible reference layers. Process points and paths always remain visible.",
    )
    show_logo: bool = Field(default=True, description="Show the BuildVision logo on the chart.")

    @model_validator(mode="after")
    def unique_layers(self):
        if len(self.layers) != len(set(self.layers)):
            raise ValueError("Chart layers must be unique.")
        return self


class Conditions(InputModel):
    units: Units = "SI"
    pressure: float | None = Field(default=None, gt=0)
    elevation: float | None = None
    dry_air_mass_flow: float | None = Field(default=None, gt=0, le=1_000_000)
    title: str = Field(default="Air treatment process", min_length=1, max_length=100)
    chart_options: ChartOptions | None = None

    @model_validator(mode="after")
    def pressure_or_elevation(self):
        if self.pressure is not None and self.elevation is not None:
            raise ValueError("Provide pressure or elevation, not both.")
        return self


class CalculationRequest(Conditions):
    states: list[StateInput] = Field(min_length=1, max_length=12)


class ProcessStep(InputModel):
    kind: Literal["sensible", "cooling_coil", "evaporative", "humidification"]
    label: str = Field(default="", max_length=64)
    target_dry_bulb: float | None = None
    relative_humidity: float | None = Field(default=None, ge=0, le=100)
    efficiency: float | None = Field(default=None, ge=0, le=1)
    delta_humidity_ratio: float | None = Field(default=None, gt=0, le=0.1)

    @model_validator(mode="after")
    def required_parameters(self):
        expected = {
            "sensible": {"target_dry_bulb"},
            "cooling_coil": {"target_dry_bulb", "relative_humidity"},
            "evaporative": {"efficiency"},
            "humidification": {"delta_humidity_ratio"},
        }[self.kind]
        parameters = {name for name in ("target_dry_bulb", "relative_humidity", "efficiency", "delta_humidity_ratio") if getattr(self, name) is not None}
        if parameters != expected:
            raise ValueError(f"{self.kind} requires exactly these parameters: {', '.join(sorted(expected))}.")
        return self


class ProcessRequest(Conditions):
    initial: StateInput
    steps: list[ProcessStep] = Field(min_length=1, max_length=11)


class MixingRequest(Conditions):
    stream_a: StateInput
    stream_b: StateInput
    fraction_a: float = Field(gt=0, lt=1, description="Fraction of total dry-air mass flow supplied by stream A.")


def temperature_to_si(value: float, units: Units) -> float:
    return (value - 32) * 5 / 9 if units == "IP" else value


def temperature_from_si(value: float, units: Units) -> float:
    return value * 9 / 5 + 32 if units == "IP" else value


def resolve_pressure(request: Conditions) -> float:
    if request.pressure is not None:
        pressure = request.pressure * (6894.757293168 if request.units == "IP" else 1000)
    elif request.elevation is not None:
        elevation = request.elevation * (0.3048 if request.units == "IP" else 1)
        if not -500 <= elevation <= 5500:
            raise ValueError("Elevation must be between -500 and 5,500 m (or its equivalent in ft).")
        pressure = psy.GetStandardAtmPressure(elevation)
    else:
        pressure = 101325.0
    if not 50000 <= pressure <= 120000:
        raise ValueError("Pressure must be between 50 and 120 kPa (7.252 and 17.405 psi).")
    return pressure


def unit_labels(units: Units) -> dict:
    return {
        "system": units,
        "temperature": "°F" if units == "IP" else "°C",
        "pressure": "psi" if units == "IP" else "kPa",
        "humidity_ratio": "lb/lb dry air" if units == "IP" else "kg/kg dry air",
        "enthalpy": "Btu/lb dry air" if units == "IP" else "kJ/kg dry air",
        "specific_volume": "ft³/lb dry air" if units == "IP" else "m³/kg dry air",
        "density": "lb/ft³" if units == "IP" else "kg/m³",
        "relative_humidity": "%",
        "mass_flow": "lb dry air/min" if units == "IP" else "kg dry air/s",
        "load": "Btu/h" if units == "IP" else "kW",
        "water_rate": "lb/h" if units == "IP" else "kg/h",
    }


def _validate_temperature(value: float, label: str = "Dry-bulb temperature") -> None:
    if not math.isfinite(value) or not -80 <= value <= 80:
        raise ValueError(f"{label} must be between -80 and 80 °C (-112 and 176 °F).")


def _state_si(state: StateInput, units: Units, pressure: float) -> dict:
    t = temperature_to_si(state.dry_bulb, units)
    _validate_temperature(t)
    if state.relative_humidity is not None:
        w = psy.GetHumRatioFromRelHum(t, state.relative_humidity / 100, pressure)
    elif state.wet_bulb is not None:
        wet_bulb = temperature_to_si(state.wet_bulb, units)
        _validate_temperature(wet_bulb, "Wet-bulb temperature")
        if wet_bulb > t:
            raise ValueError("Wet-bulb temperature cannot exceed dry-bulb temperature.")
        # PsychroLib clamps negative humidity to its minimum. Reject an impossible
        # wet-bulb input before that clamp can silently turn it into dry air.
        dry_wet_bulb = psy.GetTWetBulbFromHumRatio(t, MIN_HUM_RATIO, pressure)
        if wet_bulb < dry_wet_bulb - 0.002:
            raise ValueError("Wet-bulb temperature is below the physically possible value for dry air at this pressure.")
        w = psy.GetHumRatioFromTWetBulb(t, wet_bulb, pressure)
    elif state.dew_point is not None:
        dew_point = temperature_to_si(state.dew_point, units)
        _validate_temperature(dew_point, "Dew-point temperature")
        if dew_point > t:
            raise ValueError("Dew-point temperature cannot exceed dry-bulb temperature.")
        w = psy.GetHumRatioFromTDewPoint(dew_point, pressure)
    elif state.humidity_ratio is not None:
        w = state.humidity_ratio
    else:
        h = state.enthalpy * (BTU_PER_LB_TO_J_PER_KG if units == "IP" else 1000)
        if h < psy.GetMoistAirEnthalpy(t, 0) - 0.001:
            raise ValueError("Enthalpy is below the dry-air enthalpy at this dry-bulb temperature.")
        w = psy.GetHumRatioFromEnthalpyAndTDryBulb(h, t)
    return _from_tw(t, w, pressure, state.label)


def _from_tw(t: float, w: float, pressure: float, label: str) -> dict:
    _validate_temperature(t)
    if not math.isfinite(w) or w < 0:
        raise ValueError("Humidity ratio must be a finite, nonnegative number.")
    w = max(w, MIN_HUM_RATIO)
    saturation = psy.GetSatHumRatio(t, pressure)
    if w > saturation + 1e-9:
        raise ValueError(f"{label}: the state is supersaturated. Humidity ratio exceeds saturation at this temperature and pressure.")
    w = min(w, saturation)
    return {
        "label": label,
        "dry_bulb": t,
        "wet_bulb": psy.GetTWetBulbFromHumRatio(t, w, pressure),
        "dew_point": psy.GetTDewPointFromHumRatio(t, w, pressure),
        "relative_humidity": psy.GetRelHumFromHumRatio(t, w, pressure) * 100,
        "humidity_ratio": w,
        "enthalpy": psy.GetMoistAirEnthalpy(t, w) / 1000,
        "specific_volume": psy.GetMoistAirVolume(t, w, pressure),
        "density": psy.GetMoistAirDensity(t, w, pressure),
    }


def _display_state(si: dict, units: Units) -> dict:
    state = dict(si)
    if units == "IP":
        for name in ("dry_bulb", "wet_bulb", "dew_point"):
            state[name] = temperature_from_si(si[name], units)
        state["enthalpy"] = si["enthalpy"] * 1000 / BTU_PER_LB_TO_J_PER_KG
        state["specific_volume"] = si["specific_volume"] * 16.01846337396014
        state["density"] = si["density"] / 16.01846337396014
    return {key: round(value, 9) if isinstance(value, float) else value for key, value in state.items()}


def calculate_state(state: StateInput | dict, units: Units = "SI", pressure_pa: float = 101325.0) -> dict:
    if units not in ("SI", "IP"):
        raise ValueError("Units must be SI or IP.")
    if not math.isfinite(pressure_pa) or not 50000 <= pressure_pa <= 120000:
        raise ValueError("Pressure must be between 50,000 and 120,000 Pa.")
    return _display_state(_state_si(StateInput.model_validate(state), units, pressure_pa), units)


def chart_bounds(si_states: list[dict]) -> dict:
    temperatures = [state["dry_bulb"] for state in si_states]
    humidity = [state["humidity_ratio"] for state in si_states]
    return {
        "dry_bulb": [
            max(-80, math.floor(min(temperatures) / 5) * 5 - 5) if min(temperatures) < 0 else 0,
            min(80, math.ceil(max(temperatures) / 5) * 5 + 5) if max(temperatures) > 50 else 50,
        ],
        "humidity_ratio": [0, math.ceil(max(humidity) * 1.1 / 0.005) * 0.005 if max(humidity) > 0.030 else 0.030],
    }


def _chart_grid(si_states: list[dict], pressure: float) -> dict:
    """Authoritative surface samples for clients; no browser thermodynamics."""
    bounds = chart_bounds(si_states)
    t_min, t_max = bounds["dry_bulb"]
    w_max = bounds["humidity_ratio"][1]
    curves = []
    for rh in range(10, 101, 10):
        points = []
        for index in range(61):
            t = t_min + index * (t_max - t_min) / 60
            w = psy.GetHumRatioFromRelHum(t, rh / 100, pressure)
            if w <= w_max:
                points.append({"dry_bulb": round(t, 6), "humidity_ratio": round(w, 9),
                               "enthalpy": round(psy.GetMoistAirEnthalpy(t, w) / 1000, 6)})
        curves.append({"kind": "relative_humidity", "value": rh, "points": points})
    return {"curves": curves, "bounds": bounds,
            "units": {"dry_bulb": "°C", "humidity_ratio": "kg/kg dry air", "enthalpy": "kJ/kg dry air"}}


def _chart_paths(si_states: list[dict], kinds: list[str] | None = None, *, mixing: bool = False) -> list[dict]:
    paths = []
    edges = [(0, 2), (1, 2)] if mixing else [(i, i + 1) for i in range(len(si_states) - 1)]
    for index, (start, end) in enumerate(edges):
        a, b = si_states[start], si_states[end]
        kind = "mixing" if mixing else kinds[index] if kinds else "connection"
        points = []
        for sample in range(21):
            fraction = sample / 20
            t = a["dry_bulb"] * (1 - fraction) + b["dry_bulb"] * fraction
            w = a["humidity_ratio"] * (1 - fraction) + b["humidity_ratio"] * fraction
            if kind == "evaporative":
                w = psy.GetHumRatioFromEnthalpyAndTDryBulb(a["enthalpy"] * 1000, t)
            elif kind == "mixing":
                h = a["enthalpy"] * (1 - fraction) + b["enthalpy"] * fraction
                t = psy.GetTDryBulbFromEnthalpyAndHumRatio(h * 1000, w)
            points.append({"dry_bulb": t, "humidity_ratio": w,
                           "enthalpy": psy.GetMoistAirEnthalpy(t, w) / 1000})
        paths.append({"from": start, "to": end, "kind": kind,
                      "illustrative": kind in ("connection", "cooling_coil"), "points": points})
    return paths


def _result(request: Conditions, si_states: list[dict], pressure: float, *, kind: str = "state_sequence") -> dict:
    is_ip = request.units == "IP"
    mass_flow = request.dry_air_mass_flow
    mass_si = mass_flow / LB_PER_KG / 60 if mass_flow is not None and is_ip else mass_flow
    segments = []
    for index, (before, after) in enumerate(zip(si_states, si_states[1:])):
        dh = after["enthalpy"] - before["enthalpy"]
        dw = after["humidity_ratio"] - before["humidity_ratio"]
        # Exact decomposition in the SI enthalpy equation: sensible heat at
        # entering W, plus moisture enthalpy at leaving dry-bulb temperature.
        sensible = (1.006 + 1.86 * before["humidity_ratio"]) * (after["dry_bulb"] - before["dry_bulb"])
        load_factor = 3412.14163312794 if is_ip else 1
        water_factor = LB_PER_KG if is_ip else 1
        segment = {
            "from": index, "to": index + 1,
            "delta_enthalpy": dh * (1000 / BTU_PER_LB_TO_J_PER_KG if is_ip else 1),
            "delta_humidity_ratio": dw,
            "total_load": dh * mass_si * load_factor if mass_si is not None else None,
            "sensible_load": sensible * mass_si * load_factor if mass_si is not None else None,
            "latent_load": (dh - sensible) * mass_si * load_factor if mass_si is not None else None,
            "condensate_rate": max(0.0, -dw) * mass_si * 3600 * water_factor if mass_si is not None else None,
            "water_added_rate": max(0.0, dw) * mass_si * 3600 * water_factor if mass_si is not None else None,
        }
        segments.append({key: round(value, 9) if isinstance(value, float) else value for key, value in segment.items()})
    return {
        "engine": ENGINE,
        "kind": kind,
        "title": request.title,
        "units": unit_labels(request.units),
        "pressure": round(pressure / (6894.757293168 if is_ip else 1000), 9),
        "pressure_pa": round(pressure, 6),
        "pressure_basis": "specified" if request.pressure is not None else "standard atmosphere from elevation" if request.elevation is not None else "standard sea-level atmosphere",
        "dry_air_mass_flow": mass_flow,
        "states": [_display_state(state, request.units) for state in si_states],
        "segments": segments,
        "chart_points_si": [{key: state[key] for key in ("label", "dry_bulb", "humidity_ratio", "enthalpy")} for state in si_states],
        "chart_grid_si": _chart_grid(si_states, pressure),
        "chart_paths_si": _chart_paths(si_states),
        "assumptions": [
            "Single pressure throughout the process; moist air is an ideal gas mixture.",
            "Positive heat and moisture rates mean addition to the air; negative heat means cooling.",
            "Loads use dry-air mass flow. Total load is the air-stream enthalpy change; condensate liquid enthalpy is excluded.",
            "Sensible load uses entering humidity ratio; latent load is total minus sensible.",
            "Enthalpy uses PsychroLib's SI reference for both unit systems, not the customary IP reference.",
            "PsychroLib's minimum humidity ratio is 0.0000001; zero-moisture inputs use that numerical floor.",
            "Lines between user-specified states illustrate connections, not a solved equipment path.",
        ],
    }


def calculate_process(request: CalculationRequest | dict) -> dict:
    request = CalculationRequest.model_validate(request)
    pressure = resolve_pressure(request)
    return _result(request, [_state_si(state, request.units, pressure) for state in request.states], pressure)


def simulate_process(request: ProcessRequest | dict) -> dict:
    request = ProcessRequest.model_validate(request)
    pressure = resolve_pressure(request)
    states = [_state_si(request.initial, request.units, pressure)]
    for step in request.steps:
        previous = states[-1]
        label = step.label or {"sensible": "Sensible treatment", "cooling_coil": "Coil leaving", "evaporative": "Evaporative cooling", "humidification": "Isothermal humidification"}[step.kind]
        if step.kind == "sensible":
            t = temperature_to_si(step.target_dry_bulb, request.units)
            w = previous["humidity_ratio"]
        elif step.kind == "cooling_coil":
            t = temperature_to_si(step.target_dry_bulb, request.units)
            _validate_temperature(t)
            if t > previous["dry_bulb"] + 1e-8:
                raise ValueError("A cooling coil cannot increase dry-bulb temperature.")
            w = psy.GetHumRatioFromRelHum(t, step.relative_humidity / 100, pressure)
            if w > previous["humidity_ratio"] + 1e-9:
                raise ValueError("A cooling coil cannot add moisture. Choose an outlet humidity ratio no greater than the inlet.")
        elif step.kind == "evaporative":
            # Adiabatic direct evaporative cooler with negligible liquid-water
            # sensible enthalpy. Its saturation endpoint is solved on constant h.
            h = previous["enthalpy"] * 1000
            low, high = previous["dew_point"], previous["dry_bulb"]
            for _ in range(64):
                midpoint = (low + high) / 2
                if psy.GetSatAirEnthalpy(midpoint, pressure) > h:
                    high = midpoint
                else:
                    low = midpoint
            t = previous["dry_bulb"] - step.efficiency * (previous["dry_bulb"] - (low + high) / 2)
            w = psy.GetHumRatioFromEnthalpyAndTDryBulb(h, t)
        else:
            t = previous["dry_bulb"]
            w = previous["humidity_ratio"] + step.delta_humidity_ratio
        states.append(_from_tw(t, w, pressure, label))
    result = _result(request, states, pressure, kind="simulated_process")
    result["process_steps"] = [step.model_dump(exclude_none=True) for step in request.steps]
    result["chart_paths_si"] = _chart_paths(states, [step.kind for step in request.steps])
    result["assumptions"][-1] = "Sensible steps hold humidity ratio; coil steps use specified leaving conditions; evaporative steps hold enthalpy; humidification steps hold dry-bulb temperature. Coil paths between endpoints are illustrative."
    result["assumptions"].append("Evaporative efficiency is the fraction of the temperature approach to adiabatic saturation under the constant-enthalpy model; liquid-water sensible enthalpy is neglected.")
    return result


def mix_air(request: MixingRequest | dict) -> dict:
    request = MixingRequest.model_validate(request)
    pressure = resolve_pressure(request)
    a = _state_si(request.stream_a, request.units, pressure)
    b = _state_si(request.stream_b, request.units, pressure)
    fraction = request.fraction_a
    w = fraction * a["humidity_ratio"] + (1 - fraction) * b["humidity_ratio"]
    h = (fraction * a["enthalpy"] + (1 - fraction) * b["enthalpy"]) * 1000
    t = psy.GetTDryBulbFromEnthalpyAndHumRatio(h, w)
    mixed = _from_tw(t, w, pressure, "Mixed air")
    result = _result(request, [a, b, mixed], pressure, kind="mixing")
    # Mixing is not a sequential A -> B -> mixed process. Heating/cooling load
    # deltas on those pairs would be misleading, so return balance data instead.
    result["segments"] = []
    result["chart_paths_si"] = _chart_paths([a, b, mixed], mixing=True)
    result["mixing"] = {
        "fraction_a": fraction,
        "fraction_b": 1 - fraction,
        "basis": "dry-air mass",
        "enthalpy_balance_residual_kj_per_kg": round(mixed["enthalpy"] - h / 1000, 12),
        "humidity_ratio_balance_residual": round(mixed["humidity_ratio"] - w, 12),
    }
    result["assumptions"] = [
        "Adiabatic mixing at one pressure; fractions are on a dry-air mass basis.",
        "Conserves dry air, water vapor, and moist-air enthalpy. Supersaturated mixtures are rejected rather than silently condensing.",
        "Enthalpy uses PsychroLib's SI reference for both unit systems.",
    ]
    return result

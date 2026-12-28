"""Deterministic, concurrency-safe PsychroLib calculations.

PsychroLib is set to SI once at import time. All conversions happen at the
boundary; requests never mutate its process-global unit setting.
"""
from __future__ import annotations

import math
from typing import Literal

import psychrolib as psy
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from psychro.input_errors import InputError
from psychro.json_inputs import decimal_measurement

psy.SetUnitSystem(psy.SI)

ENGINE = {
    "name": "PsychroLib",
    "version": "2.5.0",
    "calculation_version": "1.0.1",
    "reference": "ASHRAE Handbook Fundamentals (2017), chapter 1",
    "url": "https://psychrometrics.github.io/psychrolib/api_docs.html",
    "enthalpy_reference": "PsychroLib SI reference, including when displayed in IP units",
}
Units = Literal["SI", "IP"]
BTU_PER_LB_TO_J_PER_KG = 2326.0
LB_PER_KG = 2.2046226218487757
MIN_HUM_RATIO = 1e-7
STATE_PROPERTIES = (
    "dry_bulb", "relative_humidity", "wet_bulb", "dew_point",
    "humidity_ratio", "enthalpy", "specific_volume", "density",
)
VOLUME_IP_FACTOR = 16.01846337396014
CFM_PER_M3_S = 2118.880003289315


class InputModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    @field_validator("*", mode="before")
    @classmethod
    def validate_measurements(cls, value, info):
        if cls.model_fields[info.field_name].annotation in (float, float | None):
            if isinstance(value, bool):
                raise ValueError("Provide a numeric measurement, not a boolean.")
            if isinstance(value, str):
                return decimal_measurement(value)
        return value


class StateInput(InputModel):
    label: str = Field(default="Air state", min_length=1, max_length=64)
    dry_bulb: float | None = None
    relative_humidity: float | None = Field(default=None, ge=0, le=100)
    wet_bulb: float | None = None
    dew_point: float | None = None
    humidity_ratio: float | None = Field(default=None, ge=0)
    enthalpy: float | None = None
    specific_volume: float | None = Field(default=None, gt=0)
    density: float | None = Field(default=None, gt=0)

    @model_validator(mode="after")
    def two_independent_properties(self):
        if sum(getattr(self, name) is not None for name in STATE_PROPERTIES) != 2:
            raise ValueError("Provide exactly two air-state properties: dry_bulb, wet_bulb, dew_point, relative_humidity, humidity_ratio, enthalpy, specific_volume, or density.")
        if self.dew_point is not None and self.humidity_ratio is not None:
            raise InputError("Dew point and humidity ratio describe the same moisture content at a fixed pressure. Choose a different pair of independent properties.", ("dew_point",), ("humidity_ratio",))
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
    dry_air_mass_flow: float | None = Field(default=None, gt=0)
    title: str = Field(default="Air treatment process", min_length=1, max_length=100)
    chart_options: ChartOptions | None = None

    @model_validator(mode="after")
    def pressure_or_elevation(self):
        if self.pressure is not None and self.elevation is not None:
            raise InputError("Provide pressure or elevation, not both.", ("pressure",), ("elevation",))
        mass_si = self.dry_air_mass_flow
        if mass_si is not None and self.units == "IP":
            mass_si /= LB_PER_KG * 60
        if mass_si is not None and mass_si > 1_000_000:
            raise InputError("Dry-air mass flow must not exceed 1,000,000 kg/s (132,277,357.31 lb/min).", ("dry_air_mass_flow",))
        return self


class CalculationRequest(Conditions):
    states: list[StateInput] = Field(min_length=1, max_length=12)


class ProcessStep(InputModel):
    kind: Literal["sensible", "cooling_coil", "evaporative", "humidification", "wheel"]
    label: str = Field(default="", max_length=64)
    heat_source: Literal["hot_gas_reheat"] | None = Field(default=None,
        description="Optional equipment identification for sensible heating. Hot gas reheat uses the air-side sensible model; refrigerant performance is not calculated.")
    target_dry_bulb: float | None = None
    relative_humidity: float | None = Field(default=None, ge=0, le=100)
    efficiency: float | None = Field(default=None, ge=0, le=1)
    delta_humidity_ratio: float | None = Field(default=None, gt=0)
    wheel_type: Literal["dry", "enthalpy"] | None = None
    exhaust: StateInput | None = None
    sensible_effectiveness: float | None = Field(default=None, ge=0, le=1)
    latent_effectiveness: float | None = Field(default=None, ge=0, le=1)
    total_effectiveness: float | None = Field(default=None, ge=0, le=1,
        description="Enthalpy-wheel total effectiveness on the minimum dry-air mass-flow basis. Assumes moisture effectiveness equals this value to resolve both outlet properties. Cannot be combined with sensible_effectiveness or latent_effectiveness.")
    exhaust_flow_ratio: float | None = Field(default=None, ge=0.000001, le=1_000_000,
                                             description="Return-air inlet dry-air mass flow divided by supply inlet dry-air mass flow. Defaults to 1 when exhaust_volume_flow is omitted.")
    exhaust_volume_flow: float | None = Field(default=None, gt=0,
                                              description="Actual volume flow at the return-air inlet, in m³/s for SI or CFM for IP. Requires supply dry_air_mass_flow and cannot be combined with exhaust_flow_ratio.")
    purge_fraction: float | None = Field(default=None, ge=0, lt=1,
        description="Manual purge allowance as a fraction of gross supply outlet dry-air mass flow. Diverted after recovery; additional purge-sector heat and moisture exchange are neglected.")
    purge_volume_flow: float | None = Field(default=None, ge=0,
        description="Manual actual purge volume at the calculated supply outlet, in m³/s for SI or CFM for IP. Cannot be combined with purge_fraction.")

    @model_validator(mode="after")
    def required_parameters(self):
        if self.heat_source is not None and self.kind != "sensible":
            raise InputError("Hot gas reheat is only supported for a sensible heating step.", ("kind",), ("heat_source",))
        ordinary = {"target_dry_bulb", "relative_humidity", "efficiency", "delta_humidity_ratio"}
        wheel = {"wheel_type", "exhaust", "sensible_effectiveness", "latent_effectiveness", "total_effectiveness", "exhaust_flow_ratio", "exhaust_volume_flow", "purge_fraction", "purge_volume_flow"}
        parameters = {name for name in ordinary | wheel if getattr(self, name) is not None}
        if self.kind == "wheel":
            required = {"wheel_type", "exhaust"}
            if self.total_effectiveness is None:
                required.add("sensible_effectiveness")
            if not required <= parameters or parameters & ordinary:
                invalid = sorted((required - parameters) | (parameters & ordinary))
                raise InputError("wheel requires wheel_type, exhaust, and effectiveness inputs; optional parameters are one exhaust-flow basis and one purge-flow basis.", *((name,) for name in invalid))
            if self.total_effectiveness is not None:
                if self.wheel_type != "enthalpy":
                    raise InputError("Total effectiveness is only supported for an enthalpy wheel.", ("wheel_type",), ("total_effectiveness",))
                if self.sensible_effectiveness is not None or self.latent_effectiveness is not None:
                    raise InputError("Provide total_effectiveness or separate sensible_effectiveness and latent_effectiveness, not both.",
                                     ("total_effectiveness",), *((name,) for name in ("sensible_effectiveness", "latent_effectiveness") if getattr(self, name) is not None))
            elif self.sensible_effectiveness is None:
                raise InputError("A wheel requires sensible_effectiveness, or total_effectiveness for an enthalpy wheel.", ("sensible_effectiveness",))
            if self.total_effectiveness is None and self.wheel_type == "enthalpy" and self.latent_effectiveness is None:
                raise InputError("An enthalpy wheel requires latent_effectiveness between zero and one.", ("latent_effectiveness",))
            if self.wheel_type == "dry" and self.latent_effectiveness not in (None, 0):
                raise InputError("A dry wheel transfers sensible heat only; latent_effectiveness must be zero or omitted.", ("wheel_type",), ("latent_effectiveness",))
            if self.exhaust_flow_ratio is not None and self.exhaust_volume_flow is not None:
                raise InputError("Provide exhaust_flow_ratio or exhaust_volume_flow, not both.", ("exhaust_flow_ratio",), ("exhaust_volume_flow",))
            if self.purge_fraction is not None and self.purge_volume_flow is not None:
                raise InputError("Provide purge_fraction or purge_volume_flow, not both.", ("purge_fraction",), ("purge_volume_flow",))
            if self.exhaust_flow_ratio is None and self.exhaust_volume_flow is None:
                self.exhaust_flow_ratio = 1.0
            if "label" not in self.exhaust.model_fields_set:
                self.exhaust = self.exhaust.model_copy(update={"label": "Return air inlet"})
            return self
        expected = {
            "sensible": {"target_dry_bulb"},
            "cooling_coil": {"target_dry_bulb", "relative_humidity"},
            "evaporative": {"efficiency"},
            "humidification": {"delta_humidity_ratio"},
        }[self.kind]
        if parameters != expected:
            raise InputError(f"{self.kind} requires exactly these parameters: {', '.join(sorted(expected))}.", *((name,) for name in sorted(parameters ^ expected)))
        return self


class ProcessRequest(Conditions):
    initial: StateInput
    steps: list[ProcessStep] = Field(min_length=1, max_length=11)

    @model_validator(mode="after")
    def wheel_volume_requires_supply_flow(self):
        if self.dry_air_mass_flow is None and any(step.exhaust_volume_flow is not None for step in self.steps):
            raise InputError("Wheel exhaust_volume_flow requires supply dry_air_mass_flow.", ("dry_air_mass_flow",))
        if self.dry_air_mass_flow is None and any((step.purge_fraction or 0) > 0 or (step.purge_volume_flow or 0) > 0 for step in self.steps):
            raise InputError("Wheel purge requires supply dry_air_mass_flow.", ("dry_air_mass_flow",))
        return self


class MixingRequest(Conditions):
    stream_a: StateInput
    stream_b: StateInput
    fraction_a: float = Field(ge=0, le=1, description="Fraction of total dry-air mass flow supplied by stream A, including full bypass at 0 or 1.")


def temperature_to_si(value: float, units: Units) -> float:
    converted = (value - 32) * 5 / 9 if units == "IP" else value
    # Boundary conversions through Kelvin/Rankine or serialized SI/IP values
    # can land a few ulps beyond an exact supported limit.
    for boundary in (-100., -80., 80.):
        if abs(converted - boundary) < 1e-10:
            return boundary
    return converted


def temperature_from_si(value: float, units: Units) -> float:
    return value * 9 / 5 + 32 if units == "IP" else value


def resolve_pressure(request: Conditions) -> float:
    if request.pressure is not None:
        pressure = request.pressure * (6894.757293168 if request.units == "IP" else 1000)
    elif request.elevation is not None:
        elevation = request.elevation * (0.3048 if request.units == "IP" else 1)
        if not -500 <= elevation <= 5500:
            raise InputError("Elevation must be between -500 and 5,500 m (or its equivalent in ft).", ("elevation",))
        pressure = psy.GetStandardAtmPressure(elevation)
    else:
        pressure = 101325.0
    # SI/IP conversion and the reported nine-decimal pressure can straddle an
    # exact endpoint by a few millionths of a pascal.
    for boundary in (50000., 120000.):
        if abs(pressure - boundary) <= 1e-5:
            pressure = boundary
    if not 50000 <= pressure <= 120000:
        raise InputError("Pressure must be between 50 and 120 kPa (7.252 and 17.405 psi).", ("pressure",))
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


def _validate_temperature(value: float, label: str = "Dry-bulb temperature", *, secondary: bool = False) -> None:
    # A supported dry-bulb state may have a dew point or wet bulb below -80 C.
    # PsychroLib's saturation-pressure equations remain valid down to -100 C.
    minimum = -100 if secondary else -80
    if not math.isfinite(value) or not minimum <= value <= 80:
        raise ValueError(f"{label} must be between {minimum} and 80 °C ({minimum * 9 // 5 + 32} and 176 °F).")


_MOISTURE_LIMIT = ("These conditions are below PsychroLib's minimum humidity ratio of 0.0000001 kg/kg "
                   "(lb/lb). Check the moisture units or use a model for drier air.")
# Reconstructing W from density rounded to 15 places in lb/ft³ can lose
# several 1e-14 kg/kg at 50 kPa. Allow one millionth of the numerical floor.
_MOISTURE_ROUNDOFF = 1e-13
_ZERO_RH_TOLERANCE = .01  # percentage points


def _humidity_ratio_from_vapor_pressure(vapor_pressure: float, pressure: float) -> float:
    # Check before PsychroLib replaces an unrepresentable reading with its floor.
    minimum = psy.GetVapPresFromHumRatio(MIN_HUM_RATIO, pressure)
    if vapor_pressure < minimum * (1 - _MOISTURE_ROUNDOFF / MIN_HUM_RATIO):
        raise ValueError(_MOISTURE_LIMIT)
    return psy.GetHumRatioFromVapPres(vapor_pressure, pressure)


def _humidity_ratio_from_rh(t: float, relative_humidity: float, pressure: float) -> float:
    """Convert percent RH at the SI dry bulb and pressure, checking the dry-air limit."""
    if relative_humidity == 0:
        # Preserve the documented zero convention only when its RH error is small.
        if psy.GetRelHumFromHumRatio(t, MIN_HUM_RATIO, pressure) * 100 > _ZERO_RH_TOLERANCE:
            raise ValueError(_MOISTURE_LIMIT)
        return MIN_HUM_RATIO
    return _humidity_ratio_from_vapor_pressure(psy.GetVapPresFromRelHum(t, relative_humidity / 100), pressure)


def _property_curve(name: str, value: float, pressure: float) -> tuple[float, float, float, float]:
    """Unclamped PsychroLib SI equations as W = (a + bT) / (c + dT).

    Keeping the raw equation is essential when solving a pair: PsychroLib's
    dry-air floor would otherwise turn impossible inputs into apparent roots.
    Relative humidity is the sole nonlinear curve and is handled separately.
    """
    if name == "dew_point":
        coefficients = (_humidity_ratio_from_vapor_pressure(psy.GetSatVapPres(value), pressure), 0., 1., 0.)
    elif name == "humidity_ratio":
        coefficients = (max(value, MIN_HUM_RATIO), 0., 1., 0.)
    elif name == "enthalpy":
        coefficients = (value, -1.006, 2501., 1.86)
    elif name == "wet_bulb":
        ws = psy.GetSatHumRatio(value, pressure)
        if value >= 0:
            coefficients = ((2501. - 2.326 * value) * ws + 1.006 * value, -1.006,
                            2501. - 4.186 * value, 1.86)
        else:
            coefficients = ((2830. - .24 * value) * ws + 1.006 * value, -1.006,
                            2830. - 2.1 * value, 1.86)
    elif name == "specific_volume":
        coefficients = (value * (pressure / psy.R_DA_SI) - 273.15, -1., 1.607858 * 273.15, 1.607858)
    elif name == "density":
        equivalent_temperature = pressure / psy.R_DA_SI / value
        coefficients = (equivalent_temperature - 273.15, -1.,
                        1.607858 * 273.15 - equivalent_temperature, 1.607858)
    else:
        raise ValueError("Unsupported air-state property.")
    if not all(math.isfinite(item) for item in coefficients):
        raise ValueError("The selected properties are outside the supported physical range.")
    scale = max(abs(item) for item in coefficients)
    return tuple(item / scale for item in coefficients)


def _curve_value(curve: tuple[float, float, float, float], temperature: float) -> float:
    a, b, c, d = curve
    denominator = c + d * temperature
    return (a + b * temperature) / denominator if denominator else math.nan


def _curve_intersections(first: tuple, second: tuple) -> list[float]:
    """Find all roots, including the second branch of volume/energy pairs."""
    a, b, c, d = first
    e, f, g, h = second
    quadratic, linear, constant = b*h - f*d, a*h + b*g - e*d - f*c, a*g - e*c
    scale = max(abs(quadratic), abs(linear), abs(constant))
    if scale < 1e-14:
        raise ValueError("These values do not uniquely determine an air state. Choose a different pair of independent properties.")
    quadratic, linear, constant = (value / scale for value in (quadratic, linear, constant))
    if abs(quadratic) < 1e-14:
        return [-constant / linear] if abs(linear) > 1e-14 else []
    discriminant = linear*linear - 4*quadratic*constant
    if discriminant < -1e-14:
        return []
    # This form avoids subtracting nearly equal values in a quadratic root.
    q = -.5 * (linear + math.copysign(math.sqrt(max(0., discriminant)), linear))
    return [q / quadratic, constant / q] if q else [-linear / (2 * quadratic)]


def _relative_humidity_intersections(curve: tuple, relative_humidity: float, pressure: float) -> list[float]:
    if relative_humidity == 0:
        return _curve_intersections(curve, (MIN_HUM_RATIO, 0., 1., 0.))
    a, b, c, d = curve
    # Each non-RH curve decreases with T wherever W >= 0. Split at its
    # pole and zero, then bracket against the increasing saturation curve.
    # Retain rounded measurements at the dry-bulb limits. The final candidate
    # is clamped to the supported interval and checked against both inputs.
    bounds = [-80.00001, 80.00001]
    bounds.extend(value for value in (-a/b if b else math.inf, -c/d if d else math.inf)
                  if -80 < value < 80)
    bounds = sorted(set(bounds))
    def residual(t):
        vapor_pressure = relative_humidity / 100 * psy.GetSatVapPres(t)
        target = .621945 * vapor_pressure / (pressure - vapor_pressure)
        return _curve_value(curve, t) - target
    roots = []
    for left, right in zip(bounds, bounds[1:]):
        middle_w = _curve_value(curve, (left + right) / 2)
        if not math.isfinite(middle_w) or middle_w < 0:
            continue
        # Move only poles inward. Physical range endpoints remain eligible.
        if abs(c + d*left) < 1e-14:
            left += 1e-8
        if abs(c + d*right) < 1e-14:
            right -= 1e-8
        low, high = residual(left), residual(right)
        # A small moisture residual can span several millikelvin in dry air.
        # Always solve a bracketed root before considering rounded endpoints.
        if low * high < 0:
            for _ in range(70):
                middle = (left + right) / 2
                value = residual(middle)
                if (value > 0) == (low > 0):
                    left, low = middle, value
                else:
                    right = middle
            roots.append((left + right) / 2)
        elif abs(low) <= _MOISTURE_ROUNDOFF:
            roots.append(left)
        elif abs(high) <= _MOISTURE_ROUNDOFF:
            roots.append(right)
    return roots


def _state_from_pair(state: StateInput, units: Units, pressure: float) -> dict:
    values = {name: getattr(state, name) for name in STATE_PROPERTIES if getattr(state, name) is not None}
    if "humidity_ratio" in values:
        if 0 < values["humidity_ratio"] < MIN_HUM_RATIO - _MOISTURE_ROUNDOFF:
            raise ValueError(_MOISTURE_LIMIT)
        values["humidity_ratio"] = max(values["humidity_ratio"], MIN_HUM_RATIO)
    for name in ("dry_bulb", "wet_bulb", "dew_point"):
        if name in values:
            values[name] = temperature_to_si(values[name], units)
            _validate_temperature(values[name], name.replace("_", " ").capitalize() + " temperature", secondary=name != "dry_bulb")
    if units == "IP":
        if "enthalpy" in values:
            values["enthalpy"] *= BTU_PER_LB_TO_J_PER_KG / 1000
        if "specific_volume" in values:
            values["specific_volume"] /= VOLUME_IP_FACTOR
        if "density" in values:
            values["density"] *= VOLUME_IP_FACTOR
    name = next(name for name in values if name not in ("dry_bulb", "relative_humidity"))
    curve = _property_curve(name, values[name], pressure)
    if "dry_bulb" in values:
        temperatures = [values["dry_bulb"]]
    elif "relative_humidity" in values:
        temperatures = _relative_humidity_intersections(curve, values["relative_humidity"], pressure)
    else:
        other = next(key for key in values if key != name)
        temperatures = _curve_intersections(curve, _property_curve(other, values[other], pressure))
    candidates = []
    below_floor = False
    tolerances = {"wet_bulb": .002, "dew_point": .002, "relative_humidity": .002,
                  "humidity_ratio": min(1e-8, values.get("humidity_ratio", 1.) * 1e-6),
                  "enthalpy": 1e-5, "specific_volume": 1e-8, "density": 1e-7}
    for t in temperatures:
        if not math.isfinite(t) or not -80 - 1e-5 <= t <= 80 + 1e-5:
            continue
        t = min(80., max(-80., t))
        w = _curve_value(curve, t)
        if not math.isfinite(w) or w < -1e-10:
            continue
        if w < MIN_HUM_RATIO - _MOISTURE_ROUNDOFF:
            below_floor = True
            continue
        # Rounded supplied values may put an intersection just outside
        # saturation. Try preserving T, then preserving W. The latter avoids
        # amplified moisture/enthalpy errors near the boiling-point region.
        # Either projection must still match every original input closely.
        saturation = psy.GetSatHumRatio(t, pressure)
        projections = [(t, min(max(w, MIN_HUM_RATIO), saturation))]
        if w > saturation:
            projections.append((psy.GetTDewPointFromHumRatio(80., w, pressure), w))
        for candidate_t, candidate_w in projections:
            try:
                candidate = _from_tw(candidate_t, candidate_w, pressure, state.label, wet_bulb=values.get("wet_bulb"))
            except ValueError:
                continue
            if (state.relative_humidity == 0 or state.humidity_ratio == 0) and candidate["relative_humidity"] > _ZERO_RH_TOLERANCE:
                below_floor = True
                continue
            if any(abs(candidate[key] - value) > tolerances.get(key, 1e-7)
                   for key, value in values.items() if not (key == "relative_humidity" and value == 0 and w <= MIN_HUM_RATIO + 1e-9)):
                continue
            if not any(abs(candidate["dry_bulb"] - prior["dry_bulb"]) < 1e-6 for prior in candidates):
                candidates.append(candidate)
            break
    if len(candidates) > 1:
        raise ValueError("These properties match more than one air state. Choose a different pair of independent properties.")
    if not candidates:
        if below_floor:
            raise ValueError(_MOISTURE_LIMIT)
        raise ValueError("These properties do not describe a valid air state at this pressure within -80 to 80 °C (-112 to 176 °F). Check the values or choose a different pair.")
    return candidates[0]


def _state_si(state: StateInput, units: Units, pressure: float) -> dict:
    if state.dry_bulb is None or state.specific_volume is not None or state.density is not None:
        return _state_from_pair(state, units, pressure)
    t = temperature_to_si(state.dry_bulb, units)
    _validate_temperature(t)
    wet_bulb = None
    if state.relative_humidity is not None:
        w = _humidity_ratio_from_rh(t, state.relative_humidity, pressure)
    elif state.wet_bulb is not None:
        wet_bulb = temperature_to_si(state.wet_bulb, units)
        _validate_temperature(wet_bulb, "Wet-bulb temperature", secondary=True)
        if wet_bulb > t:
            raise ValueError("Wet-bulb temperature cannot exceed dry-bulb temperature.")
        # Near freezing the ice and liquid equations overlap. Test the actual
        # supplied branch, not the inverse solver's choice of dry-air wet bulb.
        w = _curve_value(_property_curve("wet_bulb", wet_bulb, pressure), t)
        if w < -_MOISTURE_ROUNDOFF:
            raise ValueError("Wet-bulb temperature is below the physically possible value for dry air at this pressure.")
        if abs(w) <= _MOISTURE_ROUNDOFF:
            w = 0.
    elif state.dew_point is not None:
        dew_point = temperature_to_si(state.dew_point, units)
        _validate_temperature(dew_point, "Dew-point temperature", secondary=True)
        if dew_point > t:
            raise ValueError("Dew-point temperature cannot exceed dry-bulb temperature.")
        w = _humidity_ratio_from_vapor_pressure(psy.GetSatVapPres(dew_point), pressure)
    elif state.humidity_ratio is not None:
        w = state.humidity_ratio
    else:
        h = state.enthalpy * (BTU_PER_LB_TO_J_PER_KG / 1000 if units == "IP" else 1)
        w = _curve_value(_property_curve("enthalpy", h, pressure), t)
        if w < -_MOISTURE_ROUNDOFF:
            raise ValueError("Enthalpy is below the dry-air enthalpy at this dry-bulb temperature.")
        if abs(w) <= _MOISTURE_ROUNDOFF:
            w = 0.
    if w == 0:
        w = _humidity_ratio_from_rh(t, 0, pressure)
    elif w < MIN_HUM_RATIO - _MOISTURE_ROUNDOFF:
        raise ValueError(_MOISTURE_LIMIT)
    return _from_tw(t, w, pressure, state.label, wet_bulb=wet_bulb)


def _state_at_path(state: StateInput, units: Units, pressure: float, *path) -> dict:
    """Retain the supplied pair when a resolved state is physically invalid."""
    try:
        return _state_si(state, units, pressure)
    except ValueError as error:
        fields = [name for name in STATE_PROPERTIES if getattr(state, name) is not None]
        raise InputError(str(error), *(path + (field,) for field in fields)) from error


def _from_tw(t: float, w: float, pressure: float, label: str, *, wet_bulb: float | None = None) -> dict:
    # A conserved-enthalpy solve can land a few ULPs outside the supported
    # endpoints, just like a boundary unit conversion. Preserve valid mixtures
    # and wheel outlets at those endpoints without widening the physical range.
    t = temperature_to_si(t, "SI")
    _validate_temperature(t)
    if not math.isfinite(w) or w < 0:
        raise ValueError("Humidity ratio must be a finite, nonnegative number.")
    w = max(w, MIN_HUM_RATIO)
    saturation = psy.GetSatHumRatio(t, pressure)
    # A fixed 1e-9 allowance alone can hide 0.3% supersaturation at -80 °C.
    if w > saturation + min(1e-9, saturation * 1e-6):
        raise ValueError(f"{label}: the state is supersaturated. Humidity ratio exceeds saturation at this temperature and pressure.")
    w = min(w, saturation)
    return {
        "label": label,
        "dry_bulb": t,
        "wet_bulb": _precise_wet_bulb(t, w, pressure, wet_bulb),
        "dew_point": psy.GetTDewPointFromHumRatio(t, w, pressure),
        # W has already been clamped to saturation. Roundoff in the inverse
        # equation must not produce an RH that cannot be reused as an input.
        "relative_humidity": min(100., max(0., psy.GetRelHumFromHumRatio(t, w, pressure) * 100)),
        "humidity_ratio": w,
        "enthalpy": psy.GetMoistAirEnthalpy(t, w) / 1000,
        "specific_volume": psy.GetMoistAirVolume(t, w, pressure),
        "density": psy.GetMoistAirDensity(t, w, pressure),
    }


def _precise_wet_bulb(t: float, w: float, pressure: float, supplied: float | None = None) -> float:
    """Refine PsychroLib locally so reported WB can safely be reused as input.

    Its default 0.001 C tolerance is amplified by nearly parallel WB/enthalpy
    lines. Refine the same phase branch without changing its global settings.
    Prefer a supplied phase branch only when its forward equation agrees.
    """
    if supplied is not None and supplied <= t:
        expected = _curve_value(_property_curve("wet_bulb", supplied, pressure), t)
        if math.isclose(expected, w, rel_tol=1e-10, abs_tol=_MOISTURE_ROUNDOFF):
            return supplied
    wet_bulb = psy.GetTWetBulbFromHumRatio(t, w, pressure)
    low = max(psy.GetTDewPointFromHumRatio(t, w, pressure), wet_bulb - .002)
    high = min(t, wet_bulb + .002)
    if wet_bulb >= 0:
        low = max(0., low)
    else:
        high = min(math.nextafter(0., -math.inf), high)
    def residual(value):
        return _curve_value(_property_curve("wet_bulb", value, pressure), t) - w
    left, right = residual(low), residual(high)
    if left == 0:
        return low
    if right == 0:
        return high
    if left * right > 0:
        return wet_bulb
    for _ in range(35):
        middle = (low + high) / 2
        if residual(middle) < 0:
            low = middle
        else:
            high = middle
    return (low + high) / 2


def _display_state(si: dict, units: Units) -> dict:
    # Fail before serializing any state, including wheel outlets. Volume is
    # per kg of dry air while density includes both dry air and water vapor.
    t, w = si["dry_bulb"], si["humidity_ratio"]
    if not (all(math.isfinite(si[key]) for key in STATE_PROPERTIES)
            and si["dew_point"] <= si["wet_bulb"] + 1e-6 and si["wet_bulb"] <= t + 1e-6
            and 0 <= si["relative_humidity"] <= 100 and w >= MIN_HUM_RATIO
            and si["specific_volume"] > 0 and si["density"] > 0
            and math.isclose(si["density"] * si["specific_volume"], 1 + w, rel_tol=1e-10)
            and math.isclose(si["enthalpy"], 1.006 * t + w * (2501 + 1.86 * t), abs_tol=1e-10)):
        raise ValueError("The calculated air properties are inconsistent. Check the input pair and pressure.")
    state = dict(si)
    if units == "IP":
        for name in ("dry_bulb", "wet_bulb", "dew_point"):
            state[name] = temperature_from_si(si[name], units)
        state["enthalpy"] = si["enthalpy"] * 1000 / BTU_PER_LB_TO_J_PER_KG
        state["specific_volume"] = si["specific_volume"] * 16.01846337396014
        state["density"] = si["density"] / 16.01846337396014
    # Nine decimal places discard a meaningful fraction of moisture in cold or
    # very dry air, preventing reported values from being reused as inputs.
    return {key: round(value, 15) if isinstance(value, float) else value for key, value in state.items()}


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
                      "illustrative": kind in ("connection", "cooling_coil", "wheel"), "points": points})
    return paths


def _result(request: Conditions, si_states: list[dict], pressure: float, *, kind: str = "state_sequence", state_mass_flows: list[float | None] | None = None) -> dict:
    is_ip = request.units == "IP"
    mass_flow = request.dry_air_mass_flow
    segments = []
    for index, (before, after) in enumerate(zip(si_states, si_states[1:])):
        segment_mass = state_mass_flows[index] if state_mass_flows is not None else mass_flow
        segment_mass_si = segment_mass / LB_PER_KG / 60 if segment_mass is not None and is_ip else segment_mass
        dh = after["enthalpy"] - before["enthalpy"]
        dw = after["humidity_ratio"] - before["humidity_ratio"]
        # Exact decomposition in the SI enthalpy equation: sensible heat at
        # entering W, plus moisture enthalpy at leaving dry-bulb temperature.
        sensible = (1.006 + 1.86 * before["humidity_ratio"]) * (after["dry_bulb"] - before["dry_bulb"])
        latent = (2501 + 1.86 * after["dry_bulb"]) * dw
        load_factor = 3412.14163312794 if is_ip else 1
        water_factor = LB_PER_KG if is_ip else 1
        segment = {
            "from": index, "to": index + 1,
            "delta_enthalpy": dh * (1000 / BTU_PER_LB_TO_J_PER_KG if is_ip else 1),
            "delta_humidity_ratio": dw,
            "total_load": dh * segment_mass_si * load_factor if segment_mass_si is not None else None,
            "sensible_load": sensible * segment_mass_si * load_factor if segment_mass_si is not None else None,
            "latent_load": latent * segment_mass_si * load_factor if segment_mass_si is not None else None,
            "condensate_rate": max(0.0, -dw) * segment_mass_si * 3600 * water_factor if segment_mass_si is not None else None,
            "water_added_rate": max(0.0, dw) * segment_mass_si * 3600 * water_factor if segment_mass_si is not None else None,
        }
        if state_mass_flows is not None:
            segment["dry_air_mass_flow"] = segment_mass
        # Display formatting belongs to the client. Fixed decimal rounding
        # erases valid small flows, moisture differences and heat rates.
        segments.append(segment)
    return {
        "engine": ENGINE,
        "kind": kind,
        "title": request.title,
        "units": unit_labels(request.units),
        "pressure": round(pressure / (6894.757293168 if is_ip else 1000), 9),
        "pressure_pa": round(pressure, 6),
        "pressure_basis": "specified" if request.pressure is not None else "standard atmosphere from elevation" if request.elevation is not None else "standard sea-level atmosphere",
        "dry_air_mass_flow": mass_flow,
        **({"state_dry_air_mass_flows": state_mass_flows} if state_mass_flows is not None else {}),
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
            "PsychroLib's minimum humidity ratio is 0.0000001. Zero moisture uses this floor only within 0.01 percentage points of zero RH.",
            "Lines between user-specified states illustrate connections, not a solved equipment path.",
        ],
    }


def calculate_process(request: CalculationRequest | dict) -> dict:
    request = CalculationRequest.model_validate(request)
    pressure = resolve_pressure(request)
    states = [_state_at_path(state, request.units, pressure, "states", index)
              for index, state in enumerate(request.states)]
    return _result(request, states, pressure)


def _check_stream_balance(delta_h: float, delta_w: float, total_flow: float = 1.) -> None:
    # SI residuals per kg dry air. Allow the saturation projection in _from_tw
    # (at most 1e-9 kg/kg and its associated moisture enthalpy) plus roundoff.
    if not (abs(delta_w) <= 1.01e-9 * total_flow and abs(delta_h) <= 3e-6 * total_flow):
        raise ValueError("The calculated air streams do not conserve heat and moisture. Check the inlet conditions and flows.")


def _wheel_outlets(previous: dict, step: ProcessStep, request: ProcessRequest, pressure: float, label: str, mass: float | None) -> tuple[dict, dict]:
    """Effectiveness model on inlet heat-capacity and dry-air mass bases.

    The exhaust state follows conserved enthalpy and vapor, including the
    moisture-dependent heat capacity. No condensate or frost is modeled.
    """
    exhaust = _state_at_path(step.exhaust, request.units, pressure, "exhaust")
    is_ip = request.units == "IP"
    mass_si = mass / (LB_PER_KG * 60) if mass is not None and is_ip else mass
    ratio = step.exhaust_flow_ratio
    if step.exhaust_volume_flow is not None:
        if mass_si is None or mass_si <= 0:
            raise InputError("Wheel exhaust_volume_flow requires a positive supply dry_air_mass_flow in kg/s.", ("exhaust_volume_flow",))
        volume_si = step.exhaust_volume_flow / CFM_PER_M3_S if is_ip else step.exhaust_volume_flow
        exhaust_mass_si = volume_si / exhaust["specific_volume"]
        ratio = exhaust_mass_si / mass_si
        if not math.isfinite(ratio) or not 0.000001 <= ratio <= 1_000_000:
            raise InputError("Wheel exhaust / supply dry-air mass-flow ratio must be between 0.000001 and 1,000,000.", ("exhaust_volume_flow",))
    if mass_si is not None and mass_si * ratio > 1_000_000:
        raise InputError("Wheel exhaust dry-air mass flow must not exceed 1,000,000 kg/s (132,277,357.31 lb/min).", ("exhaust_volume_flow" if step.exhaust_volume_flow is not None else "exhaust_flow_ratio",))
    sensible_effectiveness = step.sensible_effectiveness
    latent_effectiveness = step.latent_effectiveness or 0.0
    cp_supply = 1.006 + 1.86 * previous["humidity_ratio"]
    cp_exhaust = 1.006 + 1.86 * exhaust["humidity_ratio"]
    if step.total_effectiveness is not None:
        approach = step.total_effectiveness * min(1.0, ratio)
        enthalpy = previous["enthalpy"] + approach * (exhaust["enthalpy"] - previous["enthalpy"])
        humidity = previous["humidity_ratio"] + approach * (exhaust["humidity_ratio"] - previous["humidity_ratio"])
        cp_outlet = 1.006 + 1.86 * humidity
        temperature = (enthalpy - 2501 * humidity) / cp_outlet
        if approach == 0:
            temperature = previous["dry_bulb"]
        elif approach == 1:
            temperature = exhaust["dry_bulb"]
        # Total effectiveness alone does not determine the moisture transfer.
        # This explicit one-value approximation also uses it for latent transfer.
        latent_effectiveness = step.total_effectiveness
        # Equivalent sensible approach, retained for result consumers. This
        # algebra avoids dividing by a zero inlet temperature difference.
        sensible_effectiveness = approach * cp_exhaust * cp_supply / (cp_outlet * min(cp_supply, ratio * cp_exhaust))
    else:
        temperature = previous["dry_bulb"] + sensible_effectiveness * min(cp_supply, ratio * cp_exhaust) / cp_supply * (exhaust["dry_bulb"] - previous["dry_bulb"])
        humidity = previous["humidity_ratio"] + latent_effectiveness * min(1.0, ratio) * (exhaust["humidity_ratio"] - previous["humidity_ratio"])
    try:
        supply_outlet = _from_tw(temperature, humidity, pressure, label, wet_bulb=previous["wet_bulb"])
    except ValueError as error:
        raise ValueError(f"Wheel supply outlet: {error} This dry-air wheel model excludes condensation and frost; reduce effectiveness or change the inlet conditions.") from error
    delta_enthalpy = supply_outlet["enthalpy"] - previous["enthalpy"]
    delta_humidity = supply_outlet["humidity_ratio"] - previous["humidity_ratio"]
    exhaust_humidity = exhaust["humidity_ratio"] - delta_humidity / ratio
    exhaust_enthalpy = exhaust["enthalpy"] - delta_enthalpy / ratio
    # At full latent effectiveness subtraction may land an ulp below the
    # numerical dry-air floor. The source states already share that floor.
    if abs(exhaust_humidity - MIN_HUM_RATIO) < 1e-14:
        exhaust_humidity = MIN_HUM_RATIO
    exhaust_temperature = (exhaust_enthalpy - 2501 * exhaust_humidity) / (1.006 + 1.86 * exhaust_humidity)
    try:
        exhaust_outlet = _from_tw(exhaust_temperature, exhaust_humidity, pressure, "Exhaust outlet",
                                  wet_bulb=exhaust["wet_bulb"])
    except ValueError as error:
        raise ValueError(f"Wheel exhaust outlet: {error} This dry-air wheel model excludes condensation and frost; reduce effectiveness or change the inlet conditions.") from error
    exhaust_core_outlet = exhaust_outlet
    purge_fraction = step.purge_fraction or 0.0
    purge_mass_si = 0.0
    if purge_fraction > 0 or (step.purge_volume_flow or 0) > 0:
        if mass_si is None or mass_si <= 0:
            raise InputError("Wheel purge requires a positive supply dry_air_mass_flow in kg/s.", ("purge_volume_flow" if step.purge_volume_flow is not None else "purge_fraction",))
        if step.purge_volume_flow is not None:
            purge_volume_si = step.purge_volume_flow / CFM_PER_M3_S if is_ip else step.purge_volume_flow
            purge_mass_si = purge_volume_si / supply_outlet["specific_volume"]
            purge_fraction = purge_mass_si / mass_si
        else:
            purge_mass_si = purge_fraction * mass_si
        if not math.isfinite(purge_mass_si) or not 0 <= purge_mass_si < mass_si or not 0 <= purge_fraction < 1:
            raise InputError("Purge airflow must be less than gross supply outlet airflow and leave a positive delivered supply flow.", ("purge_volume_flow" if step.purge_volume_flow is not None else "purge_fraction",))
    delivered_mass_si = mass_si - purge_mass_si if mass_si is not None else None
    exhaust_mass_si = mass_si * ratio if mass_si is not None else None
    exhaust_outlet_mass_si = exhaust_mass_si + purge_mass_si if exhaust_mass_si is not None else None
    if exhaust_outlet_mass_si is not None and exhaust_outlet_mass_si > 1_000_000:
        raise InputError("Wheel exhaust outlet dry-air mass flow including purge must not exceed 1,000,000 kg/s (132,277,357.31 lb/min).", ("purge_volume_flow" if step.purge_volume_flow is not None else "purge_fraction",), ("exhaust_volume_flow" if step.exhaust_volume_flow is not None else "exhaust_flow_ratio",))
    if purge_mass_si > 0:
        # Manual allowance: divert recovered supply, then mix adiabatically.
        # Additional exchange through the physical purge sector is not predicted.
        mixed_h = (exhaust_mass_si * exhaust_core_outlet["enthalpy"] + purge_mass_si * supply_outlet["enthalpy"]) / exhaust_outlet_mass_si
        mixed_w = (exhaust_mass_si * exhaust_core_outlet["humidity_ratio"] + purge_mass_si * supply_outlet["humidity_ratio"]) / exhaust_outlet_mass_si
        mixed_t = (mixed_h - 2501 * mixed_w) / (1.006 + 1.86 * mixed_w)
        try:
            exhaust_outlet = _from_tw(mixed_t, mixed_w, pressure, "Exhaust outlet")
        except ValueError as error:
            raise InputError(f"Wheel exhaust outlet after purge: {error} The purge allowance model excludes condensation and frost.", ("purge_volume_flow" if step.purge_volume_flow is not None else "purge_fraction",)) from error
    load_factor = 3412.14163312794 if is_ip else 1.0
    water_factor = LB_PER_KG if is_ip else 1.0
    mass_factor = LB_PER_KG * 60 if is_ip else 1.0
    volume_factor = CFM_PER_M3_S if is_ip else 1.0
    sensible = cp_supply * (supply_outlet["dry_bulb"] - previous["dry_bulb"])
    latent = (2501 + 1.86 * supply_outlet["dry_bulb"]) * delta_humidity
    load = delta_enthalpy * mass_si * load_factor if mass_si is not None else None
    moisture = delta_humidity * mass_si * 3600 * water_factor if mass_si is not None else None
    delivered_mass = delivered_mass_si * mass_factor if purge_mass_si > 0 else mass
    exhaust_mass = mass * ratio if mass is not None else None
    final_exhaust_mass = exhaust_outlet_mass_si * mass_factor if purge_mass_si > 0 else exhaust_mass
    enthalpy_residual = delta_enthalpy + ratio * (exhaust_outlet["enthalpy"] - exhaust["enthalpy"])
    humidity_residual = delta_humidity + ratio * (exhaust_outlet["humidity_ratio"] - exhaust["humidity_ratio"])
    if purge_mass_si > 0:
        enthalpy_residual = ((1 - purge_fraction) * supply_outlet["enthalpy"] + (ratio + purge_fraction) * exhaust_outlet["enthalpy"]
                             - previous["enthalpy"] - ratio * exhaust["enthalpy"])
        humidity_residual = ((1 - purge_fraction) * supply_outlet["humidity_ratio"] + (ratio + purge_fraction) * exhaust_outlet["humidity_ratio"]
                             - previous["humidity_ratio"] - ratio * exhaust["humidity_ratio"])
    _check_stream_balance(enthalpy_residual, humidity_residual, 1 + ratio)
    return supply_outlet, {
        "wheel_type": step.wheel_type,
        "effectiveness_mode": "total" if step.total_effectiveness is not None else "separate",
        "total_effectiveness": step.total_effectiveness,
        "exhaust_inlet": _display_state(exhaust, request.units),
        "exhaust_outlet": _display_state(exhaust_outlet, request.units),
        "exhaust_core_outlet": _display_state(exhaust_core_outlet, request.units),
        "exhaust_flow_ratio": ratio,
        "sensible_effectiveness": sensible_effectiveness,
        "latent_effectiveness": latent_effectiveness,
        "supply_dry_air_mass_flow": mass,
        "exhaust_dry_air_mass_flow": exhaust_mass,
        "supply_outlet_dry_air_mass_flow": delivered_mass,
        "exhaust_outlet_dry_air_mass_flow": final_exhaust_mass,
        "supply_outlet_volume_flow": delivered_mass_si * supply_outlet["specific_volume"] * volume_factor if delivered_mass_si is not None else None,
        "exhaust_outlet_volume_flow": exhaust_outlet_mass_si * exhaust_outlet["specific_volume"] * volume_factor if exhaust_outlet_mass_si is not None else None,
        "purge_fraction": purge_fraction,
        "purge_volume_flow": step.purge_volume_flow if step.purge_volume_flow is not None else purge_mass_si * supply_outlet["specific_volume"] * volume_factor,
        "purge_dry_air_mass_flow": purge_mass_si * mass_factor,
        "delta_enthalpy": delta_enthalpy * (1000 / BTU_PER_LB_TO_J_PER_KG if is_ip else 1),
        "delta_humidity_ratio": delta_humidity,
        "total_load": load,
        "sensible_load": sensible * mass_si * load_factor if mass_si is not None else None,
        "latent_load": latent * mass_si * load_factor if mass_si is not None else None,
        "moisture_transfer_rate": moisture,
        "exhaust_total_load": -load if load is not None else None,
        "exhaust_moisture_transfer_rate": -moisture if moisture is not None else None,
        "delivered_total_load": load * (1 - purge_fraction) if load is not None else None,
        "delivered_sensible_load": sensible * delivered_mass_si * load_factor if delivered_mass_si is not None else None,
        "delivered_latent_load": latent * delivered_mass_si * load_factor if delivered_mass_si is not None else None,
        "delivered_moisture_transfer_rate": moisture * (1 - purge_fraction) if moisture is not None else None,
        "purge_total_load": load * purge_fraction if load is not None else None,
        "enthalpy_balance_residual": enthalpy_residual * (1000 / BTU_PER_LB_TO_J_PER_KG if is_ip else 1),
        "humidity_ratio_balance_residual": humidity_residual,
        "basis": ("Total effectiveness uses the smaller dry-air mass flow and inlet enthalpy difference. Moisture effectiveness is assumed equal to total effectiveness to resolve the outlet state; this is a one-value approximation, not independent sensible and latent manufacturer ratings. "
                  if step.total_effectiveness is not None else
                  "Sensible effectiveness uses the smaller inlet heat-capacity rate; latent effectiveness uses the smaller dry-air mass flow. ") +
                 "Gross core transfers precede any purge diversion; delivered transfers exclude the diverted air. Exhaust enthalpy and moisture follow the full four-station balance.",
        "purge_basis": "Manual purge allowance: recovered supply air is diverted into exhaust and mixed adiabatically. Additional purge-sector exchange is neglected and effectiveness is held fixed. Purge volume is actual flow at the supply outlet; purge fraction is relative to gross supply outlet dry-air mass flow. EATR, seal leakage, purge-angle performance and pressure effects are not predicted.",
    }


def simulate_process(request: ProcessRequest | dict) -> dict:
    request = ProcessRequest.model_validate(request)
    pressure = resolve_pressure(request)
    states = [_state_at_path(request.initial, request.units, pressure, "initial")]
    state_mass_flows = [request.dry_air_mass_flow]
    wheels = {}
    for index, step in enumerate(request.steps):
        previous = states[-1]
        label = step.label or {"sensible": "Reheated air" if step.heat_source == "hot_gas_reheat" else "Leaving air", "cooling_coil": "Cooling coil outlet", "evaporative": "Evaporatively cooled air", "humidification": "Humidified air", "wheel": "Supply outlet"}[step.kind]
        try:
            if step.kind == "wheel":
                outlet, wheels[index] = _wheel_outlets(previous, step, request, pressure, label, state_mass_flows[-1])
                states.append(outlet)
                state_mass_flows.append(wheels[index]["supply_outlet_dry_air_mass_flow"])
                continue
            elif step.kind == "sensible":
                t = temperature_to_si(step.target_dry_bulb, request.units)
                if step.heat_source == "hot_gas_reheat" and t < previous["dry_bulb"] - 1e-8:
                    raise ValueError("A hot gas reheat coil cannot decrease dry-bulb temperature. Set leaving temperature at or above the entering temperature.")
                if step.heat_source == "hot_gas_reheat":
                    t = max(t, previous["dry_bulb"])
                w = previous["humidity_ratio"]
            elif step.kind == "cooling_coil":
                t = temperature_to_si(step.target_dry_bulb, request.units)
                try:
                    _validate_temperature(t)
                except ValueError as error:
                    raise InputError(str(error), ("target_dry_bulb",)) from error
                if t > previous["dry_bulb"] + 1e-8:
                    raise InputError("A cooling coil cannot increase dry-bulb temperature.", ("target_dry_bulb",))
                t = min(t, previous["dry_bulb"])
                try:
                    w = _humidity_ratio_from_rh(t, step.relative_humidity, pressure)
                except ValueError as error:
                    raise InputError(str(error), ("relative_humidity",)) from error
                if w > previous["humidity_ratio"] + min(1e-9, previous["humidity_ratio"] * 1e-6):
                    raise InputError("A cooling coil cannot add moisture. Choose an outlet humidity ratio no greater than the inlet.", ("target_dry_bulb",), ("relative_humidity",))
                w = min(w, previous["humidity_ratio"])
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
                w = previous["humidity_ratio"] if t == previous["dry_bulb"] else psy.GetHumRatioFromEnthalpyAndTDryBulb(h, t)
            else:
                t = previous["dry_bulb"]
                w = previous["humidity_ratio"] + step.delta_humidity_ratio
            # A bypass preserves the measured wet-bulb phase. The forward
            # balance in _precise_wet_bulb discards it when conditions change.
            states.append(_from_tw(t, w, pressure, label, wet_bulb=previous["wet_bulb"]))
            state_mass_flows.append(state_mass_flows[-1])
        except InputError as error:
            raise error.prefixed("steps", index) from error
        except ValueError as error:
            fields = {
                "sensible": ["target_dry_bulb"],
                "cooling_coil": ["target_dry_bulb", "relative_humidity"],
                "evaporative": ["efficiency"],
                "humidification": ["delta_humidity_ratio"],
                "wheel": ["sensible_effectiveness", "latent_effectiveness", "total_effectiveness", "exhaust_flow_ratio", "exhaust_volume_flow"],
            }[step.kind]
            raise InputError(str(error), *(("steps", index, field) for field in fields if getattr(step, field) is not None)) from error
    result = _result(request, states, pressure, kind="simulated_process", state_mass_flows=state_mass_flows)
    for index, wheel in wheels.items():
        segment = result["segments"][index]
        segment["wheel"] = wheel
        # Vapor removed from the supply crosses to exhaust. It is not liquid
        # condensate and must not enter condensate totals in reports.
        segment["condensate_rate"] = 0.0 if request.dry_air_mass_flow is not None else None
        segment["moisture_transfer_rate"] = wheel["moisture_transfer_rate"]
        segment["moisture_removed_rate"] = max(0.0, -wheel["moisture_transfer_rate"]) if wheel["moisture_transfer_rate"] is not None else None
    result["process_steps"] = [step.model_dump(exclude_none=True) for step in request.steps]
    result["chart_paths_si"] = _chart_paths(states, [step.kind for step in request.steps])
    result["assumptions"][-1] = "Sensible steps hold humidity ratio; coil steps use specified leaving conditions; evaporative steps hold enthalpy; humidification steps hold dry-bulb temperature. Coil and wheel paths between endpoints are illustrative."
    result["assumptions"].append("Evaporative efficiency is the fraction of the temperature approach to adiabatic saturation under the constant-enthalpy model; liquid-water sensible enthalpy is neglected.")
    if any(step.heat_source == "hot_gas_reheat" for step in request.steps):
        result["assumptions"].append("Hot gas reheat uses recovered refrigerant heat to raise air temperature at constant humidity ratio. The calculation gives the required air-side heat; available refrigerant heat and compressor performance are not modeled.")
    if wheels:
        result["assumptions"].extend([
            "Wheel sensible effectiveness uses the minimum inlet moist-air heat-capacity rate. Latent effectiveness uses the minimum dry-air mass flow. Exhaust/supply flow ratio is based on dry-air mass, not volume.",
            "Dry wheels transfer sensible heat only. Enthalpy wheels transfer sensible heat and water vapor; moisture removed from supply enters exhaust and is not condensate.",
            "Wheel gross core transfers precede any purge diversion. Delivered recovery excludes energy and vapor carried away by purge; downstream steps use the remaining supply dry-air mass flow.",
            "Manual purge allowance diverts calculated supply outlet air into the exhaust outlet with adiabatic mixing, holding effectiveness fixed and neglecting additional purge-sector heat and moisture exchange. Actual purge volume is referenced to the calculated supply outlet; a purge fraction uses gross supply outlet dry-air mass. No manufacturer-specific purge performance is inferred.",
            "Wheel four-station balances conserve total moist-air enthalpy and water vapor. Both core and mixed outlet states must be unsaturated or saturated; condensation, frost, seal leakage, carryover/EATR, purge-angle performance, pressure loss, motor heat and speed-control performance are not modeled.",
        ])
        if any(wheel["effectiveness_mode"] == "total" for wheel in wheels.values()):
            result["assumptions"].append("Total wheel effectiveness uses the minimum dry-air mass flow and inlet enthalpy difference. Total effectiveness alone does not determine outlet temperature and humidity, so this one-value approximation assumes moisture effectiveness equals total effectiveness and resolves temperature from enthalpy and humidity ratio.")
    return result


def mix_air(request: MixingRequest | dict) -> dict:
    request = MixingRequest.model_validate(request)
    pressure = resolve_pressure(request)
    a = _state_at_path(request.stream_a, request.units, pressure, "stream_a")
    b = _state_at_path(request.stream_b, request.units, pressure, "stream_b")
    fraction = request.fraction_a
    w = fraction * a["humidity_ratio"] + (1 - fraction) * b["humidity_ratio"]
    h = (fraction * a["enthalpy"] + (1 - fraction) * b["enthalpy"]) * 1000
    t = psy.GetTDryBulbFromEnthalpyAndHumRatio(h, w)
    try:
        bypass = a if fraction == 1 else b if fraction == 0 else None
        mixed = _from_tw(t, w, pressure, "Mixed air", wet_bulb=bypass["wet_bulb"] if bypass else None)
        _check_stream_balance(mixed["enthalpy"] - h / 1000, mixed["humidity_ratio"] - w)
    except ValueError as error:
        raise InputError(str(error), ("fraction_a",), ("stream_a",), ("stream_b",)) from error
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

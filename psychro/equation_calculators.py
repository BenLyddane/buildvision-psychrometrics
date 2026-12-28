"""Typed, deterministic calculators for the documented psychrometric equations.

No expression interpreter is used. Each public calculator has an explicit
input schema and a fixed Python function. PsychroLib stays in SI globally.
"""
from __future__ import annotations

import math
from copy import deepcopy
from typing import Callable, Literal

import psychrolib as psy
from pydantic import BaseModel, ConfigDict, Field

from .engine import (ENGINE, STATE_PROPERTIES, Conditions, _humidity_ratio_from_vapor_pressure,
                     _precise_wet_bulb, calculate_process, calculate_state,
                     mix_air, resolve_pressure, simulate_process)
from .glossary import DEFINITIONS
from .process_visuals import build_process_diagrams, render_process_svg
from .wheel_solver import solve_wheel

PSY_SOURCE = {"label": "PsychroLib 2.5.0 equations and API", "url": "https://psychrometrics.github.io/psychrolib/api_docs.html"}
WHEEL_SOURCE = {"label": "EnergyPlus air-to-air sensible-effectiveness reference", "url": "https://bigladdersoftware.com/epx/docs/26-1/engineering-reference/heat-exchangers.html"}
TOTAL_WHEEL_SOURCE = {"label": "ASHRAE: air-to-air energy recovery, gross total effectiveness", "url": "https://handbook.ashrae.org/handbooks/S24/SI/S24_Ch26/S24_Ch26_si.aspx"}
TRANE_SOURCE = {"label": "Trane RT-PRC121F-EN, p. 36: air heat-capacity formulas (1.085 and 4.5)", "url": "https://elibrary.tranetechnologies.com/public/commercial-hvac/Literature/Product%20Catalog/RT-PRC121F-EN_01242026.pdf"}
HYDRONIC_SOURCE = {"label": "Caleffi: hydronic heat transfer, flow and temperature difference", "url": "https://www.caleffi.com/en-us/blog/5-physical-operating-conditions-hydronic-systems"}
WATER_TONS_SOURCE = {"label": "Trane: HVAC Myths and Realities, water tonnage relation", "url": "https://www.trane.com/content/dam/Trane/Commercial/global/products-systems/education-training/continuing-education-gbci-aia-pdh/HVAC%20Myths%20and%20Realities/APP-CMC062-EN_handout.pdf"}
BTUH_PER_KW = 3412.14163312794
LB_PER_KG = 2.2046226218487757
CFM_PER_M3_S = 2118.880003289315
VOLUME_IP_FACTOR = 16.01846337396014
M3_PER_US_GALLON = .003785411784
CALCULATORS: list[dict] = []
_HANDLERS: dict[str, Callable] = {}
_CATALOG: dict[str, dict] = {}


def _display_number(value: float) -> str:
    # Keep small mass ratios legible without expanding decimal precision.
    if 0 < abs(value) < .1 and value != round(value, 2):
        return f"{value:.2e}"
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    return "0" if text == "-0" else text


def _display_operand(value: float, unit: str = "") -> str:
    text = f"{_display_number(value)} {unit}".strip()
    return f"({text})" if value < 0 or unit else text


class WheelPoints(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    supply: Literal["inlet", "outlet"] = "inlet"
    exhaust: Literal["inlet", "outlet"] = "inlet"


class _EquationInputsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, strict=True)
    calculator_id: str = Field(min_length=1, max_length=80, pattern=r"^[a-z0-9-]+$")
    inputs: dict[str, float] = Field(min_length=1, max_length=16)
    input_units: dict[str, str] = Field(default_factory=dict, max_length=16,
                                      description="Selected unit for each supplied field. Omitted fields use the catalog's default unit.")
    solve_for: str | None = Field(default=None, max_length=80,
                                  description="Optional unknown variable from the calculator's solve_for_options. Supply the inputs listed for that option.")
    wheel_points: WheelPoints | None = Field(default=None,
        description="Wheel calculators only: choose the known inlet or outlet on each airstream. Each actual airflow is measured at its selected known station. Defaults to both inlets.")


class EquationCalculationRequest(_EquationInputsRequest):
    output_units: dict[str, str] = Field(default_factory=dict, max_length=64,
                                       description="Selected unit for each result key. Omitted results retain their native unit.")
    diagram_units: Literal["SI", "IP"] | None = Field(default=None,
        description="Unit system for the physical process diagram. Omitted diagrams use the calculator's native system.")


class EquationInputConversionRequest(_EquationInputsRequest):
    target_units: dict[str, str] = Field(default_factory=dict, max_length=16,
                                       description="Fields to convert to another allowed unit. Other fields retain their selected units.")


# Each pair means canonical_value = displayed_value * scale + offset.
# Temperature differences intentionally have no absolute-temperature offset.
_UNIT_FAMILIES = {
    "temperature": {"°C": (1.0, 0.0), "°F": (5 / 9, -32 * 5 / 9), "K": (1.0, -273.15), "°R": (5 / 9, -273.15)},
    "temperature_difference": {"°C": (1.0, 0.0), "°F": (5 / 9, 0.0), "K": (1.0, 0.0), "°R": (5 / 9, 0.0)},
    # Conventional mercury columns, using the NIST SP 811 published factors.
    "pressure": {"kPa": (1000.0, 0.0), "Pa": (1.0, 0.0), "psi": (6894.757293168, 0.0), "bar": (100000.0, 0.0),
                 "hPa": (100.0, 0.0), "mbar": (100.0, 0.0), "atm": (101325.0, 0.0), "inHg": (3386.389, 0.0), "mmHg": (133.3224, 0.0)},
    "humidity_ratio": {"kg/kg dry air": (1.0, 0.0), "lb/lb dry air": (1.0, 0.0), "g/kg dry air": (.001, 0.0), "grains/lb dry air": (1 / 7000, 0.0)},
    "fraction": {"fraction": (1.0, 0.0), "%": (.01, 0.0)},
    "volume_flow": {"m³/s": (1.0, 0.0), "L/s": (.001, 0.0), "m³/h": (1 / 3600, 0.0), "m³/min": (1 / 60, 0.0),
                    "CFM": (1 / CFM_PER_M3_S, 0.0), "ft³/min": (1 / CFM_PER_M3_S, 0.0), "ft³/s": (.3048 ** 3, 0.0)},
    "mass_flow": {"kg/s": (1.0, 0.0), "lb/min": (1 / LB_PER_KG / 60, 0.0), "kg/h": (1 / 3600, 0.0), "lb/h": (1 / LB_PER_KG / 3600, 0.0),
                  "kg/min": (1 / 60, 0.0), "lb/s": (1 / LB_PER_KG, 0.0)},
    "enthalpy": {"kJ/kg dry air": (1.0, 0.0), "J/kg dry air": (.001, 0.0), "Btu/lb dry air": (2.326, 0.0)},
    "heat_rate": {"kW": (1.0, 0.0), "W": (.001, 0.0), "Btu/h": (1 / BTUH_PER_KW, 0.0), "refrigeration tons": (12000 / BTUH_PER_KW, 0.0)},
    "length": {"m": (1.0, 0.0), "ft": (.3048, 0.0)},
    "specific_volume": {"m³/kg dry air": (1.0, 0.0), "ft³/lb dry air": (1 / VOLUME_IP_FACTOR, 0.0)},
    "density": {"kg/m³": (1.0, 0.0), "lb/ft³": (VOLUME_IP_FACTOR, 0.0)},
    "dry_air_density": {"kg dry air/m³": (1.0, 0.0), "lb dry air/ft³": (VOLUME_IP_FACTOR, 0.0)},
    "liquid_volume_flow": {"US GPM": (M3_PER_US_GALLON / 60, 0.0), "L/s": (.001, 0.0),
                           "L/min": (.001 / 60, 0.0), "m³/h": (1 / 3600, 0.0), "m³/s": (1.0, 0.0)},
    "liquid_density": {"lb/US gal": (1 / LB_PER_KG / M3_PER_US_GALLON, 0.0),
                       "kg/m³": (1.0, 0.0), "kg/L": (1000.0, 0.0), "lb/ft³": (VOLUME_IP_FACTOR, 0.0)},
    "specific_heat": {"Btu/(lb·°F)": (4.1868, 0.0), "kJ/(kg·K)": (1.0, 0.0), "J/(kg·K)": (.001, 0.0)},
}
_PREFERRED_UNITS = {
    "temperature": {"SI": "°C", "IP": "°F"},
    "temperature_difference": {"SI": "°C", "IP": "°F"},
    "pressure": {"SI": "kPa", "IP": "psi"},
    "humidity_ratio": {"SI": "g/kg dry air", "IP": "grains/lb dry air"},
    "fraction": {"SI": "%", "IP": "%"},
    "volume_flow": {"SI": "m³/s", "IP": "CFM"},
    "mass_flow": {"SI": "kg/s", "IP": "lb/min"},
    "enthalpy": {"SI": "kJ/kg dry air", "IP": "Btu/lb dry air"},
    "heat_rate": {"SI": "kW", "IP": "Btu/h"},
    "length": {"SI": "m", "IP": "ft"},
    "specific_volume": {"SI": "m³/kg dry air", "IP": "ft³/lb dry air"},
    "density": {"SI": "kg/m³", "IP": "lb/ft³"},
    "dry_air_density": {"SI": "kg dry air/m³", "IP": "lb dry air/ft³"},
    "liquid_volume_flow": {"SI": "L/s", "IP": "US GPM"},
    "liquid_density": {"SI": "kg/m³", "IP": "lb/US gal"},
    "specific_heat": {"SI": "kJ/(kg·K)", "IP": "Btu/(lb·°F)"},
}


def _unit_metadata(key: str, native_unit: str) -> dict:
    quantity = {"delta_temperature": "temperature_difference", "gpm": "liquid_volume_flow",
                "fluid_density": "liquid_density"}.get(key) or next(
        name for name, family in _UNIT_FAMILIES.items() if name != "temperature_difference" and native_unit in family)
    family = _UNIT_FAMILIES[quantity]
    native_scale, native_offset = family[native_unit]
    conversions = {unit: {"scale": scale / native_scale, "offset": (offset - native_offset) / native_scale}
                   for unit, (scale, offset) in family.items()}
    return {"quantity": quantity, "units": [native_unit, *[unit for unit in family if unit != native_unit]],
            "unit_conversions": conversions, "preferred_units": dict(_PREFERRED_UNITS[quantity]),
            "preferred_unit_ip": _PREFERRED_UNITS[quantity]["IP"],
            "unit_note": "Enthalpy units share the PsychroLib SI reference; conversion does not change the zero reference." if quantity == "enthalpy" else
                         "Temperature interval: only the scale changes; no absolute-temperature offset applies." if quantity == "temperature_difference" else
                         "Pressure is absolute. inHg and mmHg use conventional mercury-column factors from NIST SP 811." if quantity == "pressure" else ""}


def _physical_help(key: str, quantity: str) -> tuple[str | None, str]:
    if key == "purge_fraction":
        return None, "Manual purge share of the gross supply outlet airflow. That air is diverted into the exhaust after core heat and moisture transfer. Zero means no purge; the share must be less than 100%."
    if key == "purge_volume_flow":
        return None, "Manual actual purge airflow measured at the calculated supply outlet state. Purge reduces delivered supply airflow and mixes into the core exhaust. Zero means no purge."
    if key == "total_effectiveness":
        return None, "Enthalpy-based total effectiveness on the minimum dry-air mass-flow basis. This one-value approximation assumes moisture effectiveness equals total effectiveness, then calculates temperature from enthalpy and humidity ratio. It is not an AHRI-certified rating calculation."
    if quantity == "liquid_volume_flow":
        return None, "Liquid volume passing through the circuit per unit time. US GPM means US gallons per minute, not Imperial gallons."
    if quantity == "liquid_density":
        return None, "Liquid mass per unit volume at the mean operating temperature. For glycol mixtures, use the manufacturer's value for the actual concentration and temperature."
    if quantity == "specific_heat":
        return None, "Heat required to raise one unit of liquid mass by one degree. Use the fluid manufacturer's value at the mean operating temperature and actual glycol concentration."
    if key in ("sensible_effectiveness", "latent_effectiveness"):
        return None, ("Operating effectiveness on the minimum entering heat-capacity-rate basis. "
                      "Both streams use their own entering moisture-dependent heat capacity."
                      if key == "sensible_effectiveness" else
                      "Operating moisture-transfer effectiveness on the minimum dry-air mass-flow basis. "
                      "Zero transfers no moisture; one transfers the maximum inlet humidity-ratio difference on that basis.")
    if key == "vapor_pressure":
        return None, "The share of the total air pressure contributed by water-vapor molecules. More water vapor gives a higher vapor pressure; at saturation it equals the saturation vapor pressure for that temperature."
    if key == "efficiency":
        return None, "The fraction of the available temperature drop achieved by the evaporative process. Zero means no evaporative cooling; 100% reaches the modeled constant-enthalpy saturation endpoint."
    if key == "fraction_a":
        return None, "The share of the combined dry-air mass supplied by stream A. Mixing uses mass shares because water and energy travel with mass; this is not a share of airflow volume."
    if quantity == "volume_flow":
        return None, "The volume of air mixture passing through a duct or piece of equipment per unit time. The same volume can contain different air masses at different temperatures or pressures, so volume flow alone does not determine a heat load."
    if quantity == "length":
        return None, "The vertical height of the location above mean sea level. Atmospheric pressure usually decreases with elevation; the pressure calculator estimates this using a standard-atmosphere model."
    if quantity == "heat_rate":
        return "total_load", "The rate at which energy is transferred to or from the air. Positive values add heat; negative values remove heat. A kilowatt is 1000 joules of energy transferred each second."
    definition_key = {"temperature": "wet_bulb" if key == "wet_bulb" else "dry_bulb",
                      "temperature_difference": "dry_bulb", "pressure": "pressure", "humidity_ratio": "humidity_ratio",
                      "fraction": "relative_humidity", "mass_flow": "mass_flow", "enthalpy": "enthalpy",
                      "specific_volume": "specific_volume", "density": "density"}[quantity]
    explanation = DEFINITIONS[definition_key]["explanation"]
    if quantity == "temperature_difference":
        explanation += " Here ΔT is the change from entering to leaving air temperature. A temperature difference uses no absolute-temperature offset."
    elif key in ("delta_grains", "humidity_increase"):
        explanation += " This field is a change in that water-vapor mass ratio, not a change in relative humidity."
    elif key == "delta_enthalpy":
        explanation += " This field is leaving enthalpy minus entering enthalpy, with both values using the same zero reference."
    return definition_key, explanation


def _input(key, label, symbol, unit, default, minimum, maximum, description=""):
    unit_metadata = _unit_metadata(key, unit)
    help_key, explanation = _physical_help(key, unit_metadata["quantity"])
    role = description or label
    return dict(key=key, label=label, symbol=symbol, unit=unit, default=default,
                min=minimum, max=maximum, description=explanation + " " + role,
                explanation=explanation, role=role, help_key=help_key, **unit_metadata)


def _temperature(key="dry_bulb", label="Dry-bulb temperature", default=25):
    symbol = {"dry_bulb": "T", "wet_bulb": "Twb", "target_temperature": "T₂", "entering_temperature": "T₁", "leaving_temperature": "T₂"}.get(key, key)
    description = "Thermodynamic wet-bulb temperature, no greater than dry bulb." if key == "wet_bulb" else "Dry-bulb air temperature in the selected unit."
    return _input(key, label, symbol, "°C", default, -100 if key == "wet_bulb" else -80, 80, description)


def _rh(key="relative_humidity", label="Relative humidity", default=50):
    symbol = {"relative_humidity": "RH", "entering_rh": "RH₁", "leaving_rh": "RH₂"}.get(key, key)
    return _input(key, label, symbol, "%", default, 0, 100, "Water-vapor pressure divided by saturation pressure. Choose percent or fraction to match your value.")


def _pressure():
    return _input("pressure", "Absolute pressure", "P", "kPa", 101.325, 50, 120, "Total absolute pressure, not gauge pressure. Use local measured pressure when available.")


def _w(key="humidity_ratio", label="Humidity ratio", default=.01):
    symbol = {"humidity_ratio": "W", "entering_humidity_ratio": "W₁", "leaving_humidity_ratio": "W₂"}.get(key, key)
    return _input(key, label, symbol, "kg/kg dry air", default, 0, None, "Water-vapor mass divided by dry-air mass. Select a mass ratio, g/kg, or grains/lb to match your value.")


def _mass():
    return _input("dry_air_mass_flow", "Dry-air mass flow", "ṁda", "kg/s", 1, .000001, 1_000_000, "Dry-air mass flow, excluding water-vapor mass.")


def _state_fields():
    return [_temperature(), _rh(), _pressure()]


def _register(id, equation_id, title, inputs, formula, use_when, assumptions=None, unit_system="SI", method="psychrolib", sources=None):
    metadata = dict(id=id, equation_id=equation_id, title=title, inputs=inputs, formula=formula,
                    use_when=use_when, description=use_when, explanation=use_when,
                    assumptions=assumptions or [], unit_system=unit_system, method=method,
                    approximate=method in {"approximation", "fluid_balance"}, sources=sources if sources is not None else [PSY_SOURCE])
    CALCULATORS.append(metadata)
    _CATALOG[id] = metadata
    def decorate(function):
        _HANDLERS[id] = function
        return function
    return decorate


def _out(key, label, value, unit, *, equivalent_to=None, conversion_input=None):
    if not math.isfinite(value):
        raise ValueError("The inputs do not produce a finite result.")
    row = dict(key=key, label=label, value=value, unit=unit,
               native_value=value, native_unit=unit, **_unit_metadata(key, unit))
    # Explicit relationships let clients choose useful alternate display units
    # without merging distinct physical quantities that happen to be equal.
    if equivalent_to is not None:
        row["equivalent_to"] = equivalent_to
    if conversion_input is not None:
        row["conversion_input"] = conversion_input
    return row


def _state_outputs(state, prefix=""):
    return [_out(prefix+key, label, state[key], unit) for key, label, unit in [
        ("dry_bulb", "Dry-bulb temperature", "°C"), ("relative_humidity", "Relative humidity", "%"),
        ("humidity_ratio", "Humidity ratio", "kg/kg dry air"), ("enthalpy", "Enthalpy", "kJ/kg dry air"),
        ("wet_bulb", "Wet-bulb temperature", "°C"), ("dew_point", "Dew-point temperature", "°C")]]


def _air_state_rows(state, prefix, label, system="SI", stream=None):
    ip = system == "IP"
    units = {"temperature": "°F" if ip else "°C", "enthalpy": "Btu/lb dry air" if ip else "kJ/kg dry air",
             "specific_volume": "ft³/lb dry air" if ip else "m³/kg dry air", "density": "lb/ft³" if ip else "kg/m³"}
    properties = [("dry_bulb", "Dry-bulb temperature", units["temperature"]),
                  ("relative_humidity", "Relative humidity", "%"),
                  ("humidity_ratio", "Humidity ratio", "lb/lb dry air" if ip else "kg/kg dry air"),
                  ("enthalpy", "Enthalpy", units["enthalpy"]),
                  ("wet_bulb", "Wet-bulb temperature", units["temperature"]),
                  ("dew_point", "Dew-point temperature", units["temperature"]),
                  ("specific_volume", "Specific volume", units["specific_volume"]),
                  ("density", "Moist-air density", units["density"])]
    return [{**_out(prefix + key, label + ": " + name.lower(), state[key], unit),
             "group_id": prefix.rstrip("_"), "group_label": label, "stream": stream or "process"}
            for key, name, unit in properties]


def _heat_outputs(value_btuh, label="Heat rate"):
    return [_out("heat_btuh", label, value_btuh, "Btu/h"),
            _out("heat_kw", label, value_btuh / BTUH_PER_KW, "kW", equivalent_to="heat_btuh"),
            _out("refrigeration_tons", "Heat-rate equivalent", value_btuh / 12000, "refrigeration tons", equivalent_to="heat_btuh")]


@_register("vapor-pressure-from-rh", "relative-humidity", "Vapor pressure from relative humidity", [_temperature(), _rh()],
           "pv = (RH / 100) × pws(T)", "Use dry bulb and relative humidity to find the water-vapor partial pressure.",
           ["This property relation does not require total atmospheric pressure. A complete state must also satisfy pv < P."])
def _vapor_from_rh(v):
    saturation = psy.GetSatVapPres(v["dry_bulb"])
    vapor = psy.GetVapPresFromRelHum(v["dry_bulb"], v["relative_humidity"] / 100)
    return [_out("vapor_pressure", "Water-vapor pressure", vapor / 1000, "kPa"), _out("saturation_pressure", "Saturation vapor pressure", saturation / 1000, "kPa")], f"pv = ({_display_number(v['relative_humidity'])}/100) × {_display_number(saturation/1000)} = {_display_number(vapor/1000)} kPa"


@_register("rh-from-vapor-pressure", "relative-humidity", "Relative humidity from vapor pressure",
           [_temperature(), _input("vapor_pressure", "Water-vapor pressure", "pv", "kPa", 1.5846, 0, 47.5)],
           "RH = 100 × pv / pws(T)", "Convert measured water-vapor partial pressure into relative humidity at a specified dry bulb.",
           ["Vapor pressure cannot exceed saturation pressure at the given temperature."])
def _rh_from_vapor(v):
    rh = psy.GetRelHumFromVapPres(v["dry_bulb"], v["vapor_pressure"] * 1000) * 100
    if rh > 100 + 1e-8:
        raise ValueError("Water-vapor pressure exceeds saturation pressure at this temperature.")
    return [_out("relative_humidity", "Relative humidity", min(rh, 100), "%")], None


@_register("humidity-ratio-from-vapor-pressure", "humidity-ratio", "Humidity ratio from vapor pressure",
           [_temperature(), _pressure(), _input("vapor_pressure", "Water-vapor pressure", "pv", "kPa", 1.5846, 0, 47.5)],
           "W = 0.621945 pv / (P − pv)", "Convert water-vapor partial pressure to moisture mass per unit dry-air mass, with a saturation check.",
           ["PsychroLib applies a minimum humidity ratio of 10⁻⁷ kg/kg."])
def _humidity_from_vapor(v):
    if v["vapor_pressure"] >= v["pressure"]:
        raise ValueError("Water-vapor partial pressure must be below total absolute pressure.")
    vapor, pressure = v["vapor_pressure"] * 1000, v["pressure"] * 1000
    w = _humidity_ratio_from_vapor_pressure(vapor, pressure) if vapor > 0 else 0.
    state = calculate_state({"dry_bulb": v["dry_bulb"], "humidity_ratio": w}, pressure_pa=pressure)
    return [_out("humidity_ratio", "Humidity ratio", state["humidity_ratio"], "kg/kg dry air"), _out("humidity_gkg", "Humidity ratio", state["humidity_ratio"] * 1000, "g/kg dry air", equivalent_to="humidity_ratio"), _out("humidity_grains", "Humidity ratio", state["humidity_ratio"] * 7000, "grains/lb dry air", equivalent_to="humidity_ratio")], None


@_register("vapor-pressure-from-humidity-ratio", "humidity-ratio", "Vapor pressure from humidity ratio", [_temperature(), _w(), _pressure()],
           "pv = P W / (0.621945 + W)", "Convert a humidity ratio to vapor pressure, checking the supplied dry-bulb state.",
           ["PsychroLib applies a minimum humidity ratio of 10⁻⁷ kg/kg."])
def _vapor_from_humidity(v):
    state = v["_states"]["state"]
    pressure = psy.GetVapPresFromHumRatio(state["humidity_ratio"], v["pressure"] * 1000)
    return [_out("vapor_pressure", "Water-vapor pressure", pressure / 1000, "kPa"), _out("relative_humidity", "Relative humidity", state["relative_humidity"], "%")], None


@_register("enthalpy-from-temperature-humidity", "enthalpy", "Enthalpy from temperature and humidity ratio", [_temperature(), _w(), _pressure()],
           "h = 1.006 T + W (2501 + 1.86 T)", "Calculate moist-air enthalpy from dry bulb and moisture content.",
           ["T is °C and h is kJ/kg dry air. Btu/lb output preserves the SI enthalpy reference."])
def _enthalpy(v):
    state = v["_states"]["state"]
    h = state["enthalpy"]
    return [_out("enthalpy", "Enthalpy", h, "kJ/kg dry air"), _out("enthalpy_ip", "Enthalpy (SI reference)", h / 2.326, "Btu/lb dry air", equivalent_to="enthalpy")], f"h = 1.006 × {_display_number(state['dry_bulb'])} + {_display_number(state['humidity_ratio'])} × (2501 + 1.86 × {_display_number(state['dry_bulb'])}) = {_display_number(h)} kJ/kg"


@_register("humidity-ratio-from-enthalpy", "enthalpy", "Humidity ratio from enthalpy", [_temperature(), _input("enthalpy", "Moist-air enthalpy", "h", "kJ/kg dry air", 50.322, None, None), _pressure()],
           "W = (h − 1.006 T) / (2501 + 1.86 T)", "Find moisture content when dry bulb and enthalpy are known.", ["Negative moisture content and supersaturated solutions are rejected."])
def _humidity_from_enthalpy(v):
    return _state_outputs(v["_states"]["state"]), None


@_register("temperature-from-enthalpy-humidity", "enthalpy", "Dry bulb from enthalpy and humidity ratio", [_input("enthalpy", "Moist-air enthalpy", "h", "kJ/kg dry air", 50.322, None, None), _w(default=.009881), _pressure()],
           "T = (h − 2501 W) / (1.006 + 1.86 W)", "Solve dry-bulb temperature from moisture content and moist-air enthalpy.", ["The resulting state must be unsaturated and within the service temperature range."])
def _temperature_from_enthalpy(v):
    return _state_outputs(v["_states"]["state"]), None


@_register("specific-volume-and-airflow", "specific-volume", "Specific volume, density, and actual airflow", [*_state_fields(), _input("volume_flow", "Actual volume flow", "V̇", "m³/s", 1, .000001, 10000)],
           "v = Rda TK (1 + 1.607858 W) / P; ρ = (1 + W) / v; ṁda = V̇ / v", "Convert an actual volume flow measured at this air state to dry-air mass flow.", ["Volume flow is actual at the supplied state, not a standardized flow. Density includes water vapor; 1/v is dry-air density."])
def _volume(v):
    state = v["_states"]["state"]
    mass = v["volume_flow"] / state["specific_volume"]
    return [_out("specific_volume", "Specific volume", state["specific_volume"], "m³/kg dry air"), _out("density", "Moist-air density", state["density"], "kg/m³"), _out("dry_air_density", "Dry-air density", 1 / state["specific_volume"], "kg dry air/m³"), _out("dry_air_mass_flow", "Dry-air mass flow", mass, "kg/s"), _out("mass_flow_ip", "Dry-air mass flow", mass * LB_PER_KG * 60, "lb/min", equivalent_to="dry_air_mass_flow"), _out("cfm", "Actual volume flow", v["volume_flow"] * CFM_PER_M3_S, "CFM")], f"ṁda = {_display_number(v['volume_flow'])} / {_display_number(state['specific_volume'])} = {_display_number(mass)} kg/s"


@_register("dew-point-from-state", "dew-point", "Dew point from an air state", _state_fields(),
           "pws(Tdp) = (RH / 100) pws(T)", "Find the temperature where cooling at constant moisture reaches saturation.", ["Below the water triple point PsychroLib uses saturation over ice. Zero humidity uses its numerical moisture floor."])
def _dew_point(v):
    state = v["_states"]["state"]
    return [_out("dew_point", "Reported dew/frost point", state["dew_point"], "°C"), _out("dew_point_f", "Reported dew/frost point", state["dew_point"] * 1.8 + 32, "°F", equivalent_to="dew_point")], None


@_register("wet-bulb-from-state", "wet-bulb", "Wet bulb from an air state", _state_fields(),
           "Solve the PsychroLib thermodynamic wet-bulb balance for Twb at T, W, P", "Find thermodynamic wet bulb from dry bulb, relative humidity, and pressure.", ["Wet bulb accounts for liquid-water or ice enthalpy and is not exactly a constant-enthalpy property."])
def _wet_bulb(v):
    state = v["_states"]["state"]
    return [_out("wet_bulb", "Thermodynamic wet bulb", state["wet_bulb"], "°C"), _out("wet_bulb_f", "Thermodynamic wet bulb", state["wet_bulb"] * 1.8 + 32, "°F", equivalent_to="wet_bulb")], None


@_register("humidity-from-wet-bulb", "wet-bulb", "Air state from dry bulb and wet bulb", [_temperature(), _temperature("wet_bulb", "Wet-bulb temperature", 18), _pressure()],
           "W = PsychroLib.GetHumRatioFromTWetBulb(T, Twb, P)", "Resolve an air state from dry- and wet-bulb measurements.", ["Wet bulb must not exceed dry bulb or imply a negative humidity ratio."])
def _from_wet_bulb(v):
    return _state_outputs(v["_states"]["state"]), None


@_register("saturation-vapor-pressure", "saturation-pressure", "Saturation vapor pressure", [_temperature()],
           "pws = exp[L(T + 273.15)] using PsychroLib's ice/liquid coefficient branches", "Calculate the saturation pressure at a dry-bulb temperature.", ["Ice branch at T ≤ 0.01 °C; liquid-water branch above 0.01 °C."])
def _saturation(v):
    p = psy.GetSatVapPres(v["dry_bulb"])
    return [_out("saturation_pa", "Saturation vapor pressure", p, "Pa"), _out("saturation_kpa", "Saturation vapor pressure", p / 1000, "kPa", equivalent_to="saturation_pa"), _out("saturation_psi", "Saturation vapor pressure", p / 6894.757293168, "psi", equivalent_to="saturation_pa")], None


@_register("standard-atmosphere-pressure", "pressure", "Pressure from elevation", [_input("elevation", "Elevation above sea level", "z", "m", 1609.344, -500, 5500)],
           "P = 101325 (1 − 2.25577×10⁻⁵ z)^5.2559", "Estimate standard atmospheric pressure at an elevation.", ["Standard atmosphere is an elevation model, not today's measured barometric pressure."])
def _pressure_from_elevation(v):
    p = psy.GetStandardAtmPressure(v["elevation"])
    if not 50000 <= p <= 120000:
        raise ValueError("The elevation implies pressure outside the service range of 50–120 kPa.")
    return [_out("pressure_kpa", "Standard atmospheric pressure", p / 1000, "kPa"), _out("pressure_psi", "Standard atmospheric pressure", p / 6894.757293168, "psi", equivalent_to="pressure_kpa"), _out("elevation_ft", "Elevation", v["elevation"] / .3048, "ft")], None


def _two_state_fields():
    return [_temperature("entering_temperature", "Entering dry bulb", 35), _rh("entering_rh", "Entering relative humidity", 55), _temperature("leaving_temperature", "Leaving dry bulb", 12), _rh("leaving_rh", "Leaving relative humidity", 95), _pressure()]


def _load_rows(result):
    segment = result["segments"][0]
    return [_out(key, label, segment[key], result["units"]["load"] if "load" in key else result["units"]["water_rate"]) for key, label in [("total_load", "Total air-stream heat rate"), ("sensible_load", "Sensible heat rate"), ("latent_load", "Latent heat rate"), ("condensate_rate", "Condensate removed"), ("water_added_rate", "Moisture added")]]


def _load_states(v):
    return [{"label": "Entering air", **v["_pairs"]["entering"]},
            {"label": "Leaving air", **v["_pairs"]["leaving"]}]


@_register("state-heat-loads", "loads", "State-to-state heat loads", [*_two_state_fields(), _mass()],
           "Qtotal = ṁda(h₂ − h₁); Qsensible = ṁda(1.006 + 1.86W₁)(T₂ − T₁); Qlatent = Qtotal − Qsensible", "Calculate total, sensible, and latent air-stream loads from two complete states.", ["Positive heat means addition to the air; cooling is negative. Sensible heat uses entering W. Liquid-condensate sensible enthalpy is excluded."])
def _state_loads(v):
    result = calculate_process({"pressure": v["pressure"], "dry_air_mass_flow": v["dry_air_mass_flow"],
                                "states": _load_states(v)})
    h1, h2 = [state["enthalpy"] for state in result["states"]]
    return _load_rows(result), f"Qtotal = {_display_number(v['dry_air_mass_flow'])} × ({_display_number(h2)} − {_display_number(h1)}) = {_display_number(result['segments'][0]['total_load'])} kW", result


@_register("actual-cfm-heat-loads", "loads", "Heat loads from actual CFM and air states", [
    _input("cfm", "Actual entering airflow", "V̇", "CFM", 1000, .000001, 1000000, "Volume flow measured at the entering air state, not standardized volume flow."),
    _input("entering_temperature", "Entering dry bulb", "T₁", "°F", 95, -112, 176), _rh("entering_rh", "Entering relative humidity", 55),
    _input("leaving_temperature", "Leaving dry bulb", "T₂", "°F", 55, -112, 176), _rh("leaving_rh", "Leaving relative humidity", 95),
    _input("pressure", "Absolute pressure", "P", "psi", 14.6959487755, 50000/6894.757293168, 120000/6894.757293168)],
    "ṁda = CFM / v₁ [lb/min]; Qtotal = 60 ṁda (h₂ − h₁) [Btu/h]", "Use actual inlet air density for CFM heat loads instead of the 1.085 or 4.5 standard-air shortcuts.",
    ["CFM is actual at the entering state. Dry-air mass is CFM divided by entering specific volume.", "PsychroLib SI balances are converted to IP. Enthalpy preserves the SI reference. Positive heat is addition; condensate liquid enthalpy is excluded."], unit_system="IP")
def _actual_cfm_loads(v):
    entering = v["_states"]["entering"]
    mass = v["cfm"] / entering["specific_volume"]
    result = calculate_process({"units": "IP", "pressure": v["pressure"], "dry_air_mass_flow": mass,
                               "states": _load_states(v)})
    rows = [_out("dry_air_mass_flow", "Dry-air mass flow", mass, "lb/min"), _out("entering_specific_volume", "Entering specific volume", entering["specific_volume"], "ft³/lb dry air"), *_load_rows(result)]
    rows.append(_out("total_load_kw", "Total air-stream heat rate", result["segments"][0]["total_load"] / BTUH_PER_KW, "kW", equivalent_to="total_load"))
    return rows, f"ṁda = {_display_number(v['cfm'])} / {_display_number(entering['specific_volume'])} = {_display_number(mass)} lb/min; Qtotal = {_display_number(result['segments'][0]['total_load'])} Btu/h", result


@_register("moisture-mass-balance", "moisture-balance", "Moisture transfer from dry-air mass flow", [_mass(), _w("entering_humidity_ratio", "Entering humidity ratio", .012), _w("leaving_humidity_ratio", "Leaving humidity ratio", .008)],
           "ṁwater,net = 3600 ṁda(W₂ − W₁)", "Calculate net vapor addition, condensate removal, and water addition from moisture-ratio differences.", ["Positive net moisture is addition to the air. The supplied humidity ratios are treated as known valid state properties."], method="balance")
def _moisture(v):
    water = 3600 * v["dry_air_mass_flow"] * (v["leaving_humidity_ratio"] - v["entering_humidity_ratio"])
    return [_out("net_moisture", "Net moisture added", water, "kg/h"), _out("condensate", "Moisture removed", max(0, -water), "kg/h"), _out("water_added", "Moisture added", max(0, water), "kg/h"), _out("net_moisture_ip", "Net moisture added", water * LB_PER_KG, "lb/h", equivalent_to="net_moisture")], f"ṁwater = 3600 × {_display_number(v['dry_air_mass_flow'])} × ({_display_number(v['leaving_humidity_ratio'])} − {_display_number(v['entering_humidity_ratio'])}) = {_display_number(water)} kg/h"


@_register("adiabatic-air-mixing", "mixing", "Mix two air streams", [
    _input("entering_temperature", "Stream A dry bulb", "TA", "°C", 35, -80, 80, "Dry-bulb temperature of stream A before mixing."),
    _input("entering_rh", "Stream A relative humidity", "RHA", "%", 55, 0, 100, "Relative humidity of stream A in the selected percent or fraction unit."),
    _input("leaving_temperature", "Stream B dry bulb", "TB", "°C", 24, -80, 80, "Dry-bulb temperature of stream B before mixing."),
    _input("leaving_rh", "Stream B relative humidity", "RHB", "%", 45, 0, 100, "Relative humidity of stream B in the selected percent or fraction unit."),
    _pressure(), _input("fraction_a", "Stream A dry-air fraction", "fA", "fraction", .25, 0, 1, "Fraction of total dry-air mass supplied by stream A, not a volume fraction. Zero uses only B; one uses only A.")],
           "Wmix = fA WA + (1−fA)WB; hmix = fA hA + (1−fA)hB", "Find the equilibrium air state from adiabatic mixing on a dry-air mass basis.", ["The inputs describe two separate streams at one pressure. Fractions are on a dry-air mass basis. Supersaturated mixtures are rejected."])
def _mix(v):
    result = mix_air({"stream_a": {"label": "Stream A", **v["_pairs"]["entering"]},
                      "stream_b": {"label": "Stream B", **v["_pairs"]["leaving"]},
                      "fraction_a": v["fraction_a"], "pressure": v["pressure"]})
    return _state_outputs(result["states"][2], "mixed_"), None, result


def _known_station_wet_bulb(v, group, station):
    # Coil and wheel solvers reconstruct SI stations from T and RH or W.
    # Near freezing, use the selected phase branch only if its forward
    # moisture balance agrees with the actual solved station.
    supplied = v["_pairs"][group].get("wet_bulb")
    if supplied is None:
        return
    wet = _precise_wet_bulb(station["dry_bulb"], station["humidity_ratio"], v["pressure"] * 1000, supplied)
    if abs(wet - supplied) > .002:
        raise ValueError("The solved station cannot reproduce the specified wet bulb. Check moisture and temperature inputs.")
    station["wet_bulb"] = wet


def _process_rows(v, step):
    result = simulate_process({"initial": {"label": "Entering air", **v["_pairs"]["state"]},
                               "steps": [step], "pressure": v["pressure"], "dry_air_mass_flow": v["dry_air_mass_flow"]})
    if "leaving" in v["_pairs"]:
        _known_station_wet_bulb(v, "leaving", result["states"][-1])
    return [*_state_outputs(result["states"][-1], "leaving_"), *_load_rows(result)], None, result


@_register("sensible-treatment", "processes", "Sensible heating or cooling", [*_state_fields(), _temperature("target_temperature", "Leaving dry bulb", 35), _mass()],
           "W₂ = W₁; T₂ = target; Q = ṁda(h₂ − h₁)", "Heat or cool without changing humidity ratio.", ["Cooling below the dew point is rejected because condensation would change W."])
def _sensible_process(v):
    return _process_rows(v, {"kind": "sensible", "target_dry_bulb": v["target_temperature"]})


@_register("specified-cooling-coil", "processes", "Cooling coil with specified outlet", [*_state_fields(), _temperature("target_temperature", "Leaving dry bulb", 12), _rh("leaving_rh", "Leaving relative humidity", 95), _mass()],
           "T₂ = target; W₂ = W(T₂, RH₂, P); Q = ṁda(h₂ − h₁)", "Calculate cooling and moisture removal from specified coil leaving conditions.", ["This is an air-state balance, not an equipment performance prediction. Outlet T and W cannot exceed inlet values. Liquid-condensate sensible enthalpy is excluded."])
def _coil(v):
    leaving = v["_states"]["leaving"]
    return _process_rows(v, {"kind": "cooling_coil", "target_dry_bulb": leaving["dry_bulb"],
                             "relative_humidity": leaving["relative_humidity"]})


@_register("isothermal-humidification", "processes", "Isothermal humidification", [*_state_fields(), _input("humidity_increase", "Humidity-ratio increase", "ΔW", "kg/kg dry air", .002, .000000001, None), _mass()],
           "T₂ = T₁; W₂ = W₁ + ΔW", "Add water vapor while holding dry-bulb temperature fixed.", ["Maintaining constant temperature is part of this model. It is not a steam-injection model. Supersaturated outlets are rejected."])
def _humidify(v):
    return _process_rows(v, {"kind": "humidification", "delta_humidity_ratio": v["humidity_increase"]})


@_register("direct-evaporative-cooling", "evaporative", "Constant-enthalpy evaporative cooling", [_temperature(default=40), _rh(default=15), _pressure(), _input("efficiency", "Approach efficiency", "ε", "fraction", .85, 0, 1), _mass()],
           "T₂ = T₁ − ε(T₁ − Tas); h₂ = h₁; W₂ = W(h₁,T₂)", "Model direct evaporative cooling toward the constant-enthalpy saturation endpoint.", ["Liquid-water sensible enthalpy is neglected. Efficiency is the approach fraction to modeled adiabatic saturation, not a certified equipment rating."])
def _evaporate(v):
    return _process_rows(v, {"kind": "evaporative", "efficiency": v["efficiency"]})


WHEEL_ASSUMPTIONS = [
    "Steady, adiabatic, noncondensing heat recovery at one pressure. A dry wheel transfers sensible heat only; an enthalpy wheel also transfers water vapor.",
    "Each airflow is an actual volume at its selected known station. Dry-air mass flow equals actual volume divided by that station's specific volume; equal CFM need not mean equal dry-air mass flow. With known outlet stations, core inlet mass flows are recovered using the purge balance.",
    "Sensible effectiveness uses the minimum entering heat-capacity rate, with cp = 1.006 + 1.86W kJ/(kg dry air·K). Moisture effectiveness uses the minimum dry-air mass flow. Enter effectiveness values consistent with these bases at the operating conditions.",
    "The sensible approach follows the cited effectiveness method. The moisture-transfer convention and exhaust h,W conservation equations are explicitly defined here; this is not the complete EnergyPlus heat-exchanger model or an AHRI-certified rating calculation.",
    "Core transfer conserves total enthalpy and water vapor exactly. Positive heat and moisture rates add to the supply stream. Moisture removed from the supply transfers to exhaust; it is not condensate.",
    "Optional manual purge is a percentage of gross supply outlet airflow or an actual volume measured at that outlet. After core transfer, purge air is diverted from supply and mixed adiabatically into core exhaust. The supplied effectiveness stays fixed; no extra purge-sector heat or moisture exchange is inferred.",
    "Gross recovery uses outside air mass flow. Delivered recovery uses the remaining supply outlet mass flow. Purge reduces supply delivery and increases exhaust outlet flow. The model does not determine purge flow from geometry or manufacturer data.",
    "Supersaturated core or mixed outlets are rejected. Condensation, frost control, leakage, carryover, bypass, motor and fan heat, pressure loss, and desiccant regeneration are outside this model. Use manufacturer data for equipment performance.",
    "Enthalpy retains the PsychroLib SI reference in every display unit. Sensible and latent rates use the supply entering-humidity convention, so latent is total minus sensible.",
]
WHEEL_FORMULA = ("ṁs = V̇s / vs; ṁe = V̇e / ve; C = ṁ(1.006 + 1.86W); "
                 "Ts,out = Ts,in + εs min(Cs,Ce)/Cs (Te,in − Ts,in); "
                 "Ws,out = Ws,in + εl min(ṁs,ṁe)/ṁs (We,in − Ws,in); "
                 "he,core = he,in − ṁs/ṁe (hs,out − hs,in); "
                 "We,core = We,in − ṁs/ṁe (Ws,out − Ws,in); "
                 "p = V̇purge / (ṁs vs,out); ṁpurge = p ṁs; ṁs,out = (1 − p) ṁs; ṁe,out = ṁe + ṁpurge; "
                 "he,out = (ṁe he,core + ṁpurge hs,out) / ṁe,out; "
                 "We,out = (ṁe We,core + ṁpurge Ws,out) / ṁe,out; "
                 "Q̇gross = ṁs (hs,out − hs,in); Q̇delivered = ṁs,out (hs,out − hs,in)")
TOTAL_WHEEL_FORMULA = WHEEL_FORMULA.replace(
    "C = ṁ(1.006 + 1.86W); Ts,out = Ts,in + εs min(Cs,Ce)/Cs (Te,in − Ts,in); "
    "Ws,out = Ws,in + εl min(ṁs,ṁe)/ṁs (We,in − Ws,in); ",
    "hs,out = hs,in + εt min(ṁs,ṁe)/ṁs (he,in − hs,in); "
    "Ws,out = Ws,in + εt min(ṁs,ṁe)/ṁs (We,in − Ws,in); "
    "Ts,out = (hs,out − 2501 Ws,out) / (1.006 + 1.86 Ws,out); ")
TOTAL_WHEEL_ASSUMPTION = ("Total effectiveness is an enthalpy-based value on the minimum dry-air mass-flow basis. "
    "It alone does not determine outlet temperature and humidity. This one-value approximation assumes moisture "
    "effectiveness equals total effectiveness, then derives temperature from enthalpy and humidity ratio. "
    "It is not an AHRI-certified total effectiveness rating calculation.")


def _wheel_purge_fraction():
    return {**_input("purge_fraction", "Purge percentage", "p", "fraction", 0, 0, 1), "exclusiveMax": True}


def _wheel_purge_volume():
    return _input("purge_volume_flow", "Actual purge airflow", "V̇purge", "m³/s", 0, 0, None)


def _wheel_fields(latent=False):
    fields = [
        _temperature("entering_temperature", "Outside air dry bulb", 35),
        _rh("entering_rh", "Outside air relative humidity", 50),
        _temperature("leaving_temperature", "Return air dry bulb", 24),
        _rh("leaving_rh", "Return air relative humidity", 50),
        _pressure(),
        _input("supply_airflow", "Actual outside air airflow", "V̇s", "m³/s", 1, .000001, 1000000,
               "Actual volume at the outside air state, not standardized airflow."),
        _input("exhaust_airflow", "Actual return inlet airflow", "V̇e", "m³/s", 1, .000001, 1000000,
               "Actual volume at the return air state, not standardized airflow."),
        _input("sensible_effectiveness", "Sensible effectiveness", "εs", "fraction", .75, 0, 1),
    ]
    if latent:
        fields.append(_input("latent_effectiveness", "Latent effectiveness", "εl", "fraction", .65, 0, 1))
    fields.append(_wheel_purge_fraction())
    return fields


def _wheel_outlet_rows(state, prefix, label):
    return _air_state_rows(state, prefix, label, stream="supply" if prefix in ("outside_air_", "supply_outlet_") else "exhaust")


def _wheel_calculation(v, wheel_type):
    supply, exhaust = v["_states"]["entering"], v["_states"]["leaving"]
    effectiveness = {}
    if "total_effectiveness" in v:
        effectiveness["total_effectiveness"] = v["total_effectiveness"]
    else:
        effectiveness["sensible_effectiveness"] = v["sensible_effectiveness"]
        if wheel_type == "enthalpy":
            effectiveness["latent_effectiveness"] = v["latent_effectiveness"]
    purge = {key: v[key] for key in ("purge_fraction", "purge_volume_flow") if key in v}
    points = v.get("_wheel_points", {"supply": "inlet", "exhaust": "inlet"})
    result = solve_wheel(supply, exhaust, points, v["supply_airflow"], v["exhaust_airflow"],
                         v["pressure"], wheel_type, effectiveness, purge)
    wheel = result["segments"][0]["wheel"]
    supply, exhaust = result["states"][0], wheel["exhaust_inlet"]
    supply_mass, exhaust_mass = wheel["supply_dry_air_mass_flow"], wheel["exhaust_dry_air_mass_flow"]
    supply_out, exhaust_out = result["states"][-1], wheel["exhaust_outlet"]
    for group, side, stations in (
        ("entering", "supply", (supply, supply_out)),
        ("leaving", "exhaust", (exhaust, exhaust_out, wheel["exhaust_core_outlet"])),
    ):
        known = stations[0 if points[side] == "inlet" else 1]
        _known_station_wet_bulb(v, group, known)
        # A wheel with no transfer on this side preserves the measured
        # phase branch at both ends, including the pre-purge station.
        for station in stations:
            if (station is not known
                    and abs(station["dry_bulb"] - known["dry_bulb"]) < 1e-10
                    and abs(station["humidity_ratio"] - known["humidity_ratio"]) < 1e-13):
                _known_station_wet_bulb(v, group, station)
    rows = [
        *_wheel_outlet_rows(supply, "outside_air_", "Outside air"),
        *_wheel_outlet_rows(supply_out, "supply_outlet_", "Supply outlet"),
        *_wheel_outlet_rows(exhaust, "return_air_", "Return air"),
        *_wheel_outlet_rows(exhaust_out, "exhaust_outlet_", "Exhaust outlet"),
        _out("supply_dry_air_mass_flow", "Outside air dry-air mass flow", supply_mass, "kg/s"),
        _out("exhaust_dry_air_mass_flow", "Return air dry-air mass flow", exhaust_mass, "kg/s"),
        _out("exhaust_flow_ratio", "Return / outside air dry-air mass-flow ratio", exhaust_mass / supply_mass, "fraction"),
        _out("supply_outlet_airflow", "Delivered supply outlet airflow", wheel["supply_outlet_volume_flow"], "m³/s"),
        _out("exhaust_outlet_airflow", "Actual exhaust outlet airflow including purge", wheel["exhaust_outlet_volume_flow"], "m³/s"),
        _out("supply_outlet_dry_air_mass_flow", "Delivered supply dry-air mass flow", wheel["supply_outlet_dry_air_mass_flow"], "kg/s"),
        _out("exhaust_outlet_dry_air_mass_flow", "Exhaust outlet dry-air mass flow including purge", wheel["exhaust_outlet_dry_air_mass_flow"], "kg/s"),
        _out("purge_fraction", "Purge share of gross supply outlet airflow", wheel["purge_fraction"], "fraction"),
        _out("purge_volume_flow", "Actual purge airflow at supply outlet", wheel["purge_volume_flow"], "m³/s"),
        _out("purge_dry_air_mass_flow", "Purge dry-air mass flow", wheel["purge_dry_air_mass_flow"], "kg/s"),
        *[_out(key, label, wheel[key], "kW") for key, label in (
            ("total_load", "Gross core total recovery"), ("sensible_load", "Gross core sensible recovery"),
            ("latent_load", "Gross core latent recovery"), ("exhaust_total_load", "Gross core heat added to exhaust"),
            ("delivered_total_load", "Delivered total recovery"), ("delivered_sensible_load", "Delivered sensible recovery"),
            ("delivered_latent_load", "Delivered latent recovery"), ("purge_total_load", "Recovery diverted with purge"))],
        _out("moisture_transfer_rate", "Gross core moisture transferred into supply", wheel["moisture_transfer_rate"], "kg/h"),
        _out("exhaust_moisture_transfer_rate", "Gross core moisture transferred into exhaust", wheel["exhaust_moisture_transfer_rate"], "kg/h"),
        _out("delivered_moisture_transfer_rate", "Delivered moisture transfer", wheel["delivered_moisture_transfer_rate"], "kg/h"),
    ]
    substitution = (f"Outside air ṁs = {_display_number(supply_mass * supply['specific_volume'])} / {_display_number(supply['specific_volume'])} = {_display_number(supply_mass)} kg/s; "
                    f"Return air ṁe = {_display_number(exhaust_mass * exhaust['specific_volume'])} / {_display_number(exhaust['specific_volume'])} = {_display_number(exhaust_mass)} kg/s; "
                    f"p = {_display_number(wheel['purge_volume_flow'])} / ({_display_number(supply_mass)} × {_display_number(supply_out['specific_volume'])}) = {_display_number(wheel['purge_fraction'])}; "
                    f"ṁpurge = {_display_number(wheel['purge_fraction'])} × {_display_number(supply_mass)} = {_display_number(wheel['purge_dry_air_mass_flow'])} kg/s; "
                    f"ṁs,out = {_display_number(supply_mass)} − {_display_number(wheel['purge_dry_air_mass_flow'])} = {_display_number(wheel['supply_outlet_dry_air_mass_flow'])} kg/s; "
                    f"ṁe,out = {_display_number(exhaust_mass)} + {_display_number(wheel['purge_dry_air_mass_flow'])} = {_display_number(wheel['exhaust_outlet_dry_air_mass_flow'])} kg/s; "
                    f"he,out = ({_display_number(exhaust_mass)} × {_display_number(wheel['exhaust_core_outlet']['enthalpy'])} + {_display_number(wheel['purge_dry_air_mass_flow'])} × {_display_number(supply_out['enthalpy'])}) / {_display_number(wheel['exhaust_outlet_dry_air_mass_flow'])} = {_display_number(exhaust_out['enthalpy'])} kJ/kg dry air; "
                    f"We,out = ({_display_number(exhaust_mass)} × {_display_number(wheel['exhaust_core_outlet']['humidity_ratio'])} + {_display_number(wheel['purge_dry_air_mass_flow'])} × {_display_number(supply_out['humidity_ratio'])}) / {_display_number(wheel['exhaust_outlet_dry_air_mass_flow'])} = {_display_number(exhaust_out['humidity_ratio'])} kg/kg dry air; "
                    f"Q̇gross = {_display_number(supply_mass)} × ({_display_number(supply_out['enthalpy'])} − {_display_number(supply['enthalpy'])}) "
                    f"= {_display_number(wheel['total_load'])} kW; "
                    f"Q̇delivered = {_display_number(wheel['supply_outlet_dry_air_mass_flow'])} × ({_display_number(supply_out['enthalpy'])} − {_display_number(supply['enthalpy'])}) = {_display_number(wheel['delivered_total_load'])} kW; "
                    f"ṁwater,delivered = 3600 × {_display_number(wheel['supply_outlet_dry_air_mass_flow'])} × ({_display_number(supply_out['humidity_ratio'])} − {_display_number(supply['humidity_ratio'])}) "
                    f"= {_display_number(wheel['delivered_moisture_transfer_rate'])} kg/h")
    return rows, substitution, result


@_register("dry-wheel", "wheel", "Dry sensible heat-recovery wheel", _wheel_fields(),
           WHEEL_FORMULA + "; εl = 0", "Calculate both outlet states and sensible recovery for a dry wheel using actual airflow at each inlet.",
           WHEEL_ASSUMPTIONS, sources=[PSY_SOURCE, WHEEL_SOURCE])
def _dry_wheel(v):
    return _wheel_calculation(v, "dry")


@_register("enthalpy-wheel", "wheel", "Enthalpy energy-recovery wheel", _wheel_fields(latent=True),
           WHEEL_FORMULA, "Calculate both outlet states, sensible and latent recovery, and moisture transfer for an enthalpy wheel.",
           WHEEL_ASSUMPTIONS, sources=[PSY_SOURCE, WHEEL_SOURCE, TOTAL_WHEEL_SOURCE])
def _enthalpy_wheel(v):
    return _wheel_calculation(v, "enthalpy")


for _wheel_id in ("dry-wheel", "enthalpy-wheel"):
    _CATALOG[_wheel_id]["optional_inputs"] = [_wheel_purge_volume()]
    _CATALOG[_wheel_id]["input_basis"] = {
        "id": "purge", "label": "Purge input", "default": "fraction", "options": [
            {"key": "fraction", "label": "Percentage", "field": "purge_fraction"},
            {"key": "volume", "label": "Actual airflow", "field": "purge_volume_flow"},
        ],
    }
    _CATALOG[_wheel_id]["wheel_station_options"] = {
        "supply": [{"key": "inlet", "label": "Outside air"}, {"key": "outlet", "label": "Supply outlet"}],
        "exhaust": [{"key": "inlet", "label": "Return air"}, {"key": "outlet", "label": "Exhaust outlet"}],
    }

_CATALOG["enthalpy-wheel"]["optional_inputs"].append(
    _input("total_effectiveness", "Total effectiveness", "εt", "fraction", .7, 0, 1))
_CATALOG["enthalpy-wheel"]["effectiveness_basis"] = {
    "id": "effectiveness", "label": "Effectiveness input", "default": "separate", "options": [
        {"key": "separate", "label": "Sensible and latent", "fields": ["sensible_effectiveness", "latent_effectiveness"], "formula": WHEEL_FORMULA},
        {"key": "total", "label": "Total effectiveness", "fields": ["total_effectiveness"], "formula": TOTAL_WHEEL_FORMULA},
    ],
}


@_register("temperature-unit-conversion", "conversions", "Temperature conversion", [_input("temperature_c", "Temperature", "T", "°C", 25, -273.15, 10000)],
           "T°F = 1.8 T°C + 32; TK = T°C + 273.15", "Convert temperature between Celsius, Fahrenheit, kelvin, and Rankine.", ["A temperature interval converts without the 32-degree offset."], unit_system="SI ↔ IP", method="unit_conversion", sources=[])
def _temperature_conversion(v):
    return [_out("fahrenheit", "Temperature", v["temperature_c"] * 1.8 + 32, "°F", conversion_input="temperature_c"),
            _out("kelvin", "Temperature", v["temperature_c"] + 273.15, "K", equivalent_to="fahrenheit", conversion_input="temperature_c")], None


@_register("humidity-unit-conversion", "conversions", "Humidity-ratio conversion", [_w()],
           "Wg/kg = 1000 W; Wgrains/lb = 7000 W; Wlb/lb = Wkg/kg", "Convert moisture ratio between kg/kg, lb/lb, g/kg, and grains/lb in either direction.", ["These are mass ratios, not relative humidity."], unit_system="SI ↔ IP", method="unit_conversion", sources=[])
def _humidity_conversion(v):
    return [_out("g_per_kg", "Humidity ratio", v["humidity_ratio"] * 1000, "g/kg dry air", conversion_input="humidity_ratio"),
            _out("grains_per_lb", "Humidity ratio", v["humidity_ratio"] * 7000, "grains/lb dry air", equivalent_to="g_per_kg", conversion_input="humidity_ratio"),
            _out("lb_per_lb", "Humidity ratio", v["humidity_ratio"], "lb/lb dry air", equivalent_to="g_per_kg", conversion_input="humidity_ratio")], None


@_register("pressure-elevation-conversion", "conversions", "Pressure and elevation conversion", [_input("pressure_kpa", "Absolute pressure", "P", "kPa", 101.325, .001, 100000), _input("elevation_m", "Elevation", "z", "m", 1000, -10000, 100000)],
           "Ppsi = PkPa × 1000 / 6894.757293168; zft = zm / 0.3048", "Convert supplied pressure and elevation independently in either direction between SI and IP.", ["This converts units only. It does not infer pressure from elevation."], unit_system="SI ↔ IP", method="unit_conversion", sources=[])
def _pressure_conversion(v):
    return [_out("pressure_psi", "Absolute pressure", v["pressure_kpa"] * 1000 / 6894.757293168, "psi", conversion_input="pressure_kpa"),
            _out("pressure_pa", "Absolute pressure", v["pressure_kpa"] * 1000, "Pa", equivalent_to="pressure_psi", conversion_input="pressure_kpa"),
            _out("elevation_ft", "Elevation", v["elevation_m"] / .3048, "ft", conversion_input="elevation_m")], None


@_register("energy-airflow-unit-conversion", "conversions", "Energy, mass flow, and volume flow conversion", [
    _input("heat_kw", "Heat rate", "Q̇", "kW", 10, -1e9, 1e9), _input("enthalpy", "Enthalpy", "h", "kJ/kg dry air", 50, -10000, 100000),
    _input("mass_flow", "Dry-air mass flow", "ṁda", "kg/s", 1, 0, 1e6), _input("volume_flow", "Volume flow", "V̇", "m³/s", 1, 0, 1e6)],
    "QBtu/h = 3412.141633 QkW; hBtu/lb = hkJ/kg / 2.326; ṁlb/min = 132.2773573 ṁkg/s; CFM = 2118.880003 V̇m³/s", "Convert common heat and airflow units in either direction between SI and IP without assuming air density.", ["Btu/lb enthalpy preserves the SI reference. Mass flow and volume flow are independently supplied and are not assumed equivalent."], unit_system="SI ↔ IP", method="unit_conversion", sources=[])
def _flow_conversion(v):
    return [_out("heat_btuh", "Heat rate", v["heat_kw"] * BTUH_PER_KW, "Btu/h", conversion_input="heat_kw"),
            _out("enthalpy_btulb", "Enthalpy (SI reference)", v["enthalpy"] / 2.326, "Btu/lb dry air", conversion_input="enthalpy"),
            _out("mass_flow_lbmin", "Dry-air mass flow", v["mass_flow"] * LB_PER_KG * 60, "lb/min", conversion_input="mass_flow"),
            _out("cfm", "Volume flow", v["volume_flow"] * CFM_PER_M3_S, "CFM", conversion_input="volume_flow")], None


CFM_INPUT = _input("cfm", "Airflow", "CFM", "ft³/min", 1000, 0, 1000000, "Airflow used with the stated standard-air approximation.")
SHORTCUT_SIGN = "Differences are leaving minus entering. Positive adds heat or moisture to the air; negative removes it. Refrigeration tons are only a heat-rate conversion (12,000 Btu/h per ton), not an equipment selection."


@_register("hvac-sensible-cfm", "hvac-sensible", "Sensible heat: 1.085 × CFM × ΔT", [CFM_INPUT, _input("delta_temperature", "Temperature difference", "ΔT", "°F", 20, -300, 300, "Leaving dry bulb minus entering dry bulb. Negative for cooling.")],
           "Qsensible = 1.085 × CFM × ΔT", "Quick sensible heat estimate using the standard-air coefficient published in Trane's rooftop catalog.",
           ["1.085 is a fixed standard-air coefficient. For example, nominal density 0.075 lb/ft³ × nominal specific heat 0.241111 Btu/(lb·°F) × 60 min/h gives approximately 1.085. These are fixed assumptions, not state-derived properties.", "The coefficient does not correct for actual temperature, humidity, or altitude.", SHORTCUT_SIGN, "This is an HVAC approximation, not a PsychroLib state calculation."], unit_system="IP", method="approximation", sources=[TRANE_SOURCE])
def _hvac_sensible(v):
    q = 1.085 * v["cfm"] * v["delta_temperature"]
    return _heat_outputs(q, "Signed sensible heat"), f"Qsensible = 1.085 × {_display_number(v['cfm'])} × {_display_operand(v['delta_temperature'])} = {_display_number(q)} Btu/h"


@_register("hvac-total-cfm", "hvac-total", "Total heat: 4.5 × CFM × Δh", [CFM_INPUT, _input("delta_enthalpy", "Enthalpy difference", "Δh", "Btu/lb dry air", 10, -1000, 1000, "Leaving minus entering enthalpy. Both values must use the same enthalpy reference.")],
           "Qtotal = 4.5 × CFM × Δh; 4.5 = 60 × 0.075", "Quick total air-stream heat estimate using a fixed dry-air density.",
           ["Assumes dry-air density is exactly 0.075 lb dry air/ft³, so hourly dry-air mass is CFM × 60 × 0.075. Actual density varies with state and pressure.", "Both enthalpies must share the same reference; do not mix customary IP and SI-reference enthalpy values.", SHORTCUT_SIGN, "This fixed-density shortcut is not a PsychroLib state calculation."], unit_system="IP", method="approximation", sources=[TRANE_SOURCE])
def _hvac_total(v):
    q = 4.5 * v["cfm"] * v["delta_enthalpy"]
    return _heat_outputs(q, "Signed total heat"), f"Qtotal = (60 × 0.075) × {_display_number(v['cfm'])} × {_display_operand(v['delta_enthalpy'])} = {_display_number(q)} Btu/h"


@_register("hvac-latent-cfm", "hvac-latent", "Latent heat: 0.68 × CFM × Δgrains", [CFM_INPUT, _input("delta_grains", "Moisture difference", "Δgrains", "grains/lb dry air", 20, -3500, 3500, "Leaving minus entering water-vapor mass ratio in the selected unit. This is not relative humidity.")],
           "Qlatent ≈ 0.68 × CFM × Δgrains", "Quick latent heat estimate from airflow and a moisture-content difference.",
           ["Uses fixed dry-air density 0.075 lb/ft³ and approximate latent heat 1060 Btu/lb water. Their coefficient is 0.075 × 60 × 1060 / 7000 = 0.6814286, rounded here to 0.68.", "Latent heat depends on the chosen thermodynamic model and temperature. This estimate does not equal the exact engine's total-minus-sensible decomposition.", SHORTCUT_SIGN, "This is an HVAC approximation derived from the declared density, latent heat, and unit conversions; it is not a PsychroLib state calculation."], unit_system="IP", method="approximation", sources=[])
def _hvac_latent(v):
    q = .68 * v["cfm"] * v["delta_grains"]
    return _heat_outputs(q, "Signed latent heat"), f"Qlatent ≈ 0.68 × {_display_number(v['cfm'])} × {_display_operand(v['delta_grains'])} = {_display_number(q)} Btu/h"


@_register("hvac-moisture-cfm", "hvac-moisture", "Moisture transfer from CFM and grains", [CFM_INPUT, _input("delta_grains", "Moisture difference", "Δgrains", "grains/lb dry air", -20, -3500, 3500, "Leaving minus entering humidity ratio in the selected unit. Negative means moisture removal.")],
           "ṁwater = 4.5 × CFM × Δgrains / 7000", "Estimate water-vapor addition or removal with the same fixed-density basis as the 4.5 total-load shortcut.",
           ["Assumes dry-air density 0.075 lb/ft³; 7000 grains = 1 lb. The coefficient follows from these declared assumptions and unit conversions. Use actual-state airflow calculations when density correction matters.", "Positive net rate means moisture added; negative means removed. This is a mass-balance approximation and does not size a condensate drain."], unit_system="IP", method="approximation", sources=[])
def _hvac_moisture(v):
    water = 4.5 * v["cfm"] * v["delta_grains"] / 7000
    return [_out("net_moisture_lbh", "Net moisture added", water, "lb/h"), _out("net_moisture_kgh", "Net moisture added", water / LB_PER_KG, "kg/h", equivalent_to="net_moisture_lbh"), _out("moisture_removed", "Moisture removed", max(0, -water), "lb/h"), _out("moisture_added", "Moisture added", max(0, water), "lb/h")], f"ṁwater = 4.5 × {_display_number(v['cfm'])} × {_display_operand(v['delta_grains'])} / 7000 = {_display_number(water)} lb/h"


def _with_explanation(field, explanation):
    return dict(field, help_key=None, explanation=explanation,
                description=explanation + " " + field["role"])


LIQUID_HEAT_HELP = "The rate of sensible heat transfer into the liquid. Positive values heat the liquid; negative values cool it."
LIQUID_DELTA = _with_explanation(
    _input("delta_temperature", "Water temperature difference", "ΔT", "°F", 10, -300, 300,
           "Leaving liquid temperature minus entering liquid temperature. Negative when the liquid is cooled."),
    "The liquid temperature change across the equipment. A temperature difference uses no absolute-temperature offset.")
GPM_INPUT = _input("gpm", "Water flow", "GPM", "US GPM", 24, 0, 1_000_000,
                   "Liquid flow in US gallons per minute or the selected metric unit.")
WATER_ASSUMPTIONS = [
    "Liquid water only. The rounded coefficient 500 uses approximately 8.33 lb/US gal × 1 Btu/(lb·°F) × 60 min/h, representative of water near 60°F.",
    "Density and specific heat vary with temperature. For glycol mixtures or other fluid properties, use the liquid heat calculator with supplied density and specific heat.",
    "ΔT is leaving minus entering liquid temperature. Positive heat warms the liquid; negative heat cools it. A cooling coil warms its chilled water while cooling the air.",
    "Steady sensible heat transfer with no freezing, boiling or other phase change. Refrigeration tons are a signed heat-rate equivalent at 12,000 Btu/h per ton, not an equipment selection.",
]


@_register("hvac-water-gpm", "hvac-water", "Water heat: 500 × GPM × ΔT", [GPM_INPUT, LIQUID_DELTA],
           "Q = 500 × GPM × ΔT", "Estimate water-side heat transfer, required water flow, or temperature difference for chilled-water and hot-water circuits.",
           WATER_ASSUMPTIONS, unit_system="IP", method="approximation", sources=[HYDRONIC_SOURCE])
def _hvac_water(v):
    q = 500 * v["gpm"] * v["delta_temperature"]
    return _heat_outputs(q, "Signed water heat"), f"Q = 500 × {_display_number(v['gpm'])} × {_display_operand(v['delta_temperature'])} = {_display_number(q)} Btu/h"


@_register("hvac-water-tons", "hvac-water-tons", "Water tonnage: GPM × ΔT / 24", [GPM_INPUT, LIQUID_DELTA],
           "tons = GPM × ΔT / 24", "Estimate water-side refrigeration tons, GPM, or temperature difference. At a 10°F water rise, 2.4 GPM transfers one ton.",
           [*WATER_ASSUMPTIONS, "24 = 12,000 / 500. This is the same fixed-water approximation expressed in refrigeration tons."],
           unit_system="IP", method="approximation", sources=[HYDRONIC_SOURCE, WATER_TONS_SOURCE])
def _hvac_water_tons(v):
    tons = v["gpm"] * v["delta_temperature"] / 24
    return _heat_outputs(tons * 12000, "Signed water heat"), f"tons = {_display_number(v['gpm'])} × {_display_operand(v['delta_temperature'])} / 24 = {_display_number(tons)} refrigeration tons"


@_register("hydronic-fluid-heat", "hydronic-fluid-heat", "Liquid heat: 60 × ρ × cp × GPM × ΔT", [
    dict(GPM_INPUT, label="Liquid flow"), dict(LIQUID_DELTA, label="Liquid temperature difference"),
    _input("fluid_density", "Liquid density", "ρ", "lb/US gal", 8.33, .000001, None),
    _input("specific_heat", "Liquid specific heat", "cp", "Btu/(lb·°F)", 1, .000001, None)],
    "Q = 60 × ρ × cp × GPM × ΔT", "Solve for heat transfer, liquid flow, temperature difference, density, or specific heat when the other four values are known.",
    ["Supply liquid properties at the mean operating temperature and actual concentration. Defaults illustrate water only; no glycol concentration or fluid property model is applied.",
     "Density is in lb/US gal and specific heat in Btu/(lb·°F) in the native formula. 60 converts minutes to hours. In SI, Q (kW) = ρ (kg/m³) × V̇ (m³/s) × cp (kJ/(kg·K)) × ΔT (K).",
     "Assumes steady flow and constant mean liquid properties, with no freezing, boiling or other phase change.",
     "ΔT is leaving minus entering liquid temperature. Positive heat warms the liquid; negative heat cools it. Tonnage is a heat-rate equivalent, not an equipment selection."],
    unit_system="IP", method="fluid_balance", sources=[HYDRONIC_SOURCE])
def _hydronic_fluid_heat(v):
    q = 60 * v["fluid_density"] * v["specific_heat"] * v["gpm"] * v["delta_temperature"]
    substitution = (f"Q = 60 × {_display_number(v['fluid_density'])} × {_display_number(v['specific_heat'])} × "
                    f"{_display_number(v['gpm'])} × {_display_operand(v['delta_temperature'])} = {_display_number(q)} Btu/h")
    return _heat_outputs(q, "Signed liquid heat"), substitution


for _id in ("hvac-water-gpm", "hvac-water-tons", "hydronic-fluid-heat"):
    _CATALOG[_id]["approximation_label"] = "Fluid estimate" if _id == "hydronic-fluid-heat" else "Water estimate"


def _add_state_group(calculator_id, group_id, label, default_properties, key_map=None, prefix=""):
    """Publish all valid state fields while retaining the original API keys."""
    definition = _CATALOG[calculator_id]
    system = "IP" if definition["unit_system"] == "IP" else "SI"
    key_map = key_map or {}
    original = {field["key"]: field for field in definition["inputs"]}
    defaults = {prop: original[key_map.get(prop, prefix + prop)]["default"] for prop in default_properties}
    pressure = original["pressure"]["default"] * (6894.757293168 if system == "IP" else 1000)
    reference = calculate_state(defaults, system, pressure)
    specs = {
        "dry_bulb": ("Dry bulb", "T", "°F" if system == "IP" else "°C", -112 if system == "IP" else -80, 176 if system == "IP" else 80),
        "wet_bulb": ("Wet bulb", "Twb", "°F" if system == "IP" else "°C", -148 if system == "IP" else -100, 176 if system == "IP" else 80),
        "dew_point": ("Dew point", "Tdp", "°F" if system == "IP" else "°C", -148 if system == "IP" else -100, 176 if system == "IP" else 80),
        "relative_humidity": ("Relative humidity", "RH", "%", 0, 100),
        "humidity_ratio": ("Humidity ratio", "W", "lb/lb dry air" if system == "IP" else "kg/kg dry air", 0, None),
        "enthalpy": ("Enthalpy", "h", "Btu/lb dry air" if system == "IP" else "kJ/kg dry air", None, None),
        "specific_volume": ("Specific volume", "v", "ft³/lb dry air" if system == "IP" else "m³/kg dry air", .000000001, None),
        "density": ("Moist-air density", "ρ", "lb/ft³" if system == "IP" else "kg/m³", .000000001, None),
    }
    fields = []
    for prop in STATE_PROPERTIES:
        key = key_map.get(prop, prefix + prop)
        name, symbol, unit, low, high = specs[prop]
        field = dict(original[key]) if key in original else _input(key, name, symbol, unit, reference[prop], low, high)
        field.update(property=prop, explanation=DEFINITIONS[prop]["explanation"], help_key=prop)
        fields.append(field)
    definition.setdefault("state_groups", []).append({"id": group_id, "label": label,
        "default_properties": list(default_properties), "properties": fields})


for _id, _pair in {
    "vapor-pressure-from-humidity-ratio": ("dry_bulb", "humidity_ratio"),
    "enthalpy-from-temperature-humidity": ("dry_bulb", "humidity_ratio"),
    "humidity-ratio-from-enthalpy": ("dry_bulb", "enthalpy"),
    "temperature-from-enthalpy-humidity": ("enthalpy", "humidity_ratio"),
    "specific-volume-and-airflow": ("dry_bulb", "relative_humidity"),
    "dew-point-from-state": ("dry_bulb", "relative_humidity"),
    "wet-bulb-from-state": ("dry_bulb", "relative_humidity"),
    "humidity-from-wet-bulb": ("dry_bulb", "wet_bulb"),
    "sensible-treatment": ("dry_bulb", "relative_humidity"),
    "specified-cooling-coil": ("dry_bulb", "relative_humidity"),
    "isothermal-humidification": ("dry_bulb", "relative_humidity"),
    "direct-evaporative-cooling": ("dry_bulb", "relative_humidity"),
}.items():
    _add_state_group(_id, "state", "Entering air" if _id in {"sensible-treatment", "specified-cooling-coil", "isothermal-humidification", "direct-evaporative-cooling"} else "Air state", _pair)

for _id in ("state-heat-loads", "actual-cfm-heat-loads", "adiabatic-air-mixing", "dry-wheel", "enthalpy-wheel"):
    _wheel = _id in {"dry-wheel", "enthalpy-wheel"}
    for _prefix, _label in (("entering", "Outside air" if _wheel else "Stream A" if _id == "adiabatic-air-mixing" else "Entering air"),
                            ("leaving", "Return air" if _wheel else "Stream B" if _id == "adiabatic-air-mixing" else "Leaving air")):
        _add_state_group(_id, _prefix, _label, ("dry_bulb", "relative_humidity"),
                         {"dry_bulb": _prefix + "_temperature", "relative_humidity": _prefix + "_rh"}, _prefix + "_")

_add_state_group("specified-cooling-coil", "leaving", "Leaving air", ("dry_bulb", "relative_humidity"),
                 {"dry_bulb": "target_temperature", "relative_humidity": "leaving_rh"}, "leaving_")

for _id, _title, _use_when in (
    ("vapor-pressure-from-humidity-ratio", "Vapor pressure from an air state", "Choose two independent air properties and pressure to find the water-vapor partial pressure."),
    ("enthalpy-from-temperature-humidity", "Enthalpy from an air state", "Choose two independent air properties and pressure to calculate moist-air enthalpy."),
    ("humidity-ratio-from-enthalpy", "Humidity ratio from an air state", "Choose two independent air properties and pressure to calculate moisture content."),
    ("temperature-from-enthalpy-humidity", "Dry bulb from an air state", "Choose two independent air properties and pressure to calculate dry-bulb temperature."),
    ("humidity-from-wet-bulb", "Resolve an air state", "Choose any two independent air-state properties and pressure to calculate the remaining properties."),
    ("wet-bulb-from-state", "Wet bulb from an air state", "Choose two independent air properties and pressure to find thermodynamic wet bulb."),
):
    _CATALOG[_id].update(title=_title, use_when=_use_when, description=_use_when, explanation=_use_when)


_INVERSE_HANDLERS: dict[tuple[str, str], Callable] = {}


def _add_solve_options(calculator_id, result_field, variables, formulas, handler):
    definition = _CATALOG[calculator_id]
    fields = [result_field, *variables]
    definition["default_solve_for"] = result_field["key"]
    definition["solve_for_options"] = [{"key": field["key"], "label": field["label"],
        "inputs": [dict(other) for other in fields if other["key"] != field["key"]],
        "formula": formulas.get(field["key"], definition["formula"])} for field in fields]
    for field in variables:
        _INVERSE_HANDLERS[(calculator_id, field["key"])] = lambda values, key=field["key"]: handler(values, key)


def _quotient(numerator, denominator):
    if denominator == 0:
        raise ValueError("These inputs do not determine a unique result because the divisor is zero. Choose another input combination.")
    if not math.isfinite(denominator):
        raise ValueError("These inputs do not produce a finite divisor. Reduce the input magnitudes.")
    result = numerator / denominator
    if not math.isfinite(result):
        raise ValueError("These inputs do not produce a finite result.")
    return result


def _bounded_output(field, value):
    for kind in ("min", "max"):
        bound = field[kind]
        outside = bound is not None and (value < bound if kind == "min" else value > bound)
        if outside and math.isclose(value, bound, rel_tol=1e-12, abs_tol=0):
            value = float(bound)
    if field["min"] is not None and value < field["min"] or field["max"] is not None and value > field["max"]:
        raise ValueError(f"The calculated {field['label'].lower()} is outside its supported range. Check the signs and input values.")
    return [_out(field["key"], field["label"], value, field["unit"])], None


def _add_product_solver(calculator_id, coefficient, result_key, result_label, result_unit, coefficient_expression=None,
                        result_symbol=None, result_explanation=None):
    definition = _CATALOG[calculator_id]
    variables = definition["inputs"]
    coefficient_text = coefficient_expression or f"{coefficient:g}"
    result = _input(result_key, result_label, result_symbol or ("Q" if result_unit == "Btu/h" else "ṁwater"), result_unit,
                    coefficient * math.prod(field["default"] for field in variables), None, None)
    if result_explanation:
        result = _with_explanation(result, result_explanation)
    def inverse(values, target):
        field = next(field for field in variables if field["key"] == target)
        known = [other for other in variables if other["key"] != target]
        value = _quotient(values[result_key], coefficient * math.prod(values[other["key"]] for other in known))
        rows, _ = _bounded_output(field, value)
        denominator = " × ".join([coefficient_text, *[_display_operand(values[other["key"]], other["unit"]) for other in known]])
        substitution = (f"{field['symbol']} = {_display_operand(values[result_key], result_unit)} / "
                        f"({denominator}) = "
                        f"{_display_number(rows[0]['value'])} {field['unit']}")
        return rows, substitution
    formulas = {}
    for field in variables:
        denominator = " × ".join([coefficient_text, *[other["symbol"] for other in variables if other["key"] != field["key"]]])
        formulas[field["key"]] = f"{field['symbol']} = {result['symbol']} / ({denominator})"
    _add_solve_options(calculator_id, result, variables, formulas, inverse)


_add_product_solver("hvac-sensible-cfm", 1.085, "heat_btuh", "Sensible heat rate", "Btu/h")
_add_product_solver("hvac-total-cfm", 4.5, "heat_btuh", "Total heat rate", "Btu/h")
_add_product_solver("hvac-latent-cfm", .68, "heat_btuh", "Latent heat rate", "Btu/h")
_add_product_solver("hvac-moisture-cfm", 4.5 / 7000, "net_moisture_lbh", "Net moisture added", "lb/h", "(4.5 / 7000)")
_add_product_solver("hvac-water-gpm", 500, "heat_btuh", "Water heat rate", "Btu/h", result_explanation=LIQUID_HEAT_HELP)
_add_product_solver("hvac-water-tons", 1 / 24, "refrigeration_tons", "Water tonnage", "refrigeration tons", "(1 / 24)",
                    result_symbol="tons", result_explanation=LIQUID_HEAT_HELP + " One refrigeration ton equals 12,000 Btu/h.")
_add_product_solver("hydronic-fluid-heat", 60, "heat_btuh", "Liquid heat rate", "Btu/h", result_explanation=LIQUID_HEAT_HELP)


def _selected_definition(request):
    if request.calculator_id not in _CATALOG:
        raise ValueError("Unknown calculator_id. Choose a calculator from the equation catalog.")
    definition = dict(_CATALOG[request.calculator_id])
    if request.wheel_points is not None and not definition.get("wheel_station_options"):
        raise ValueError("wheel_points is only supported by wheel calculators.")
    if definition.get("wheel_station_options"):
        definition = deepcopy(definition)
        points = (request.wheel_points or WheelPoints()).model_dump()
        for group, side in zip(definition.get("state_groups", []), ("supply", "exhaust")):
            old_label = group["label"]
            label = next(option["label"] for option in definition["wheel_station_options"][side] if option["key"] == points[side])
            group["label"] = label
            for field in group["properties"]:
                field["label"] = field["label"].replace(old_label, label)
            for field in definition["inputs"]:
                field["label"] = field["label"].replace(old_label, label)
                if field["key"] == side + "_airflow":
                    field["label"] = label + " actual airflow"
    if definition.get("effectiveness_basis") and "total_effectiveness" in request.inputs:
        if any(key in request.inputs for key in ("sensible_effectiveness", "latent_effectiveness")):
            raise ValueError("Provide total effectiveness or separate sensible and latent effectiveness, not both.")
        total = next(field for field in definition["optional_inputs"] if field["key"] == "total_effectiveness")
        definition["inputs"] = [total if field["key"] == "sensible_effectiveness" else field
                                for field in definition["inputs"] if field["key"] != "latent_effectiveness"]
        definition["formula"] = TOTAL_WHEEL_FORMULA
        definition["approximate"] = True
        definition["assumptions"] = [*definition["assumptions"], TOTAL_WHEEL_ASSUMPTION]
    if request.solve_for is not None:
        selected = next((option for option in definition.get("solve_for_options", []) if option["key"] == request.solve_for), None)
        if selected is None:
            raise ValueError("Unsupported solve_for variable. Choose one of this calculator's solve_for_options.")
        definition.update(inputs=selected["inputs"], formula=selected["formula"])
    if basis := definition.get("input_basis"):
        basis_keys = {option["field"] for option in basis["options"]}
        supplied = basis_keys & request.inputs.keys()
        if len(supplied) > 1:
            raise ValueError(f"{basis['label']} accepts only one of: {', '.join(sorted(basis_keys))}.")
        available = {field["key"]: field for field in [*definition["inputs"], *definition.get("optional_inputs", [])]}
        selected = available[next(iter(supplied))] if supplied else None
        fields = []
        for field in definition["inputs"]:
            if field["key"] not in basis_keys:
                fields.append(field)
            elif selected is not None:
                fields.append(selected)
                selected = None
        definition["inputs"] = fields
    for group in definition.get("state_groups", []):
        selected = [field for field in group["properties"] if field["key"] in request.inputs]
        if len(selected) != 2:
            raise ValueError(f"{group['label']} requires exactly two independent air-state properties.")
        if {field["property"] for field in selected} == {"dew_point", "humidity_ratio"}:
            raise ValueError("Dew point and humidity ratio describe the same moisture content. Choose two independent properties.")
        group_keys = {field["key"] for field in group["properties"]}
        fields, inserted = [], False
        for field in definition["inputs"]:
            if field["key"] in group_keys:
                if not inserted:
                    # Retain original field order for existing clients.
                    defaults = [prop for prop in group["default_properties"]]
                    selected.sort(key=lambda item: defaults.index(item["property"]) if item["property"] in defaults else len(defaults))
                    fields.extend(selected)
                    inserted = True
            else:
                fields.append(field)
        definition["inputs"] = fields
    return definition


def _resolve_state_inputs(definition, values):
    if not definition.get("state_groups"):
        return dict(values), {}
    resolved, pairs = {}, {}
    system = "IP" if definition["unit_system"] == "IP" else "SI"
    # Even an exact 120 kPa can return as 120000.00000000001 Pa via psi.
    pressure = resolve_pressure(Conditions(units=system, pressure=values["pressure"]))
    for group in definition["state_groups"]:
        key = group["id"]
        pairs[key] = {field["property"]: values[field["key"]] for field in group["properties"] if field["key"] in values}
        resolved[key] = calculate_state(pairs[key], system, pressure)
    # Passing the selected pair to the process engine preserves the wet-bulb
    # phase branch that can be lost by converting through the default pair.
    return {**values, "_states": resolved, "_pairs": pairs}, resolved


def _normalize_inputs(request: _EquationInputsRequest) -> tuple[dict, dict, dict]:
    definition = _selected_definition(request)
    expected = {field["key"] for field in definition["inputs"]}
    actual = set(request.inputs)
    if actual != expected:
        messages = []
        if expected - actual:
            messages.append("missing: " + ", ".join(sorted(expected - actual)))
        if actual - expected:
            messages.append("unknown: " + ", ".join(sorted(actual - expected)))
        raise ValueError("Invalid calculator inputs (" + "; ".join(messages) + ").")
    if set(request.input_units) - expected:
        raise ValueError("Unknown input_units fields: " + ", ".join(sorted(set(request.input_units) - expected)) + ".")
    normalized, effective_units = {}, {}
    for field in definition["inputs"]:
        key = field["key"]
        unit = request.input_units.get(key, field["unit"])
        if unit not in field["unit_conversions"]:
            raise ValueError(f"Unsupported unit '{unit}' for {field['label']}. Allowed units: {', '.join(field['units'])}.")
        conversion = field["unit_conversions"][unit]
        value = request.inputs[key] * conversion["scale"] + conversion["offset"]
        if not math.isfinite(value):
            raise ValueError(f"{field['label']} does not convert to a finite value.")
        # Float conversion at an exact boundary (for example 176 °F = 80 °C)
        # can be a few ULPs outside it. Clamp only that numerical round-off.
        for kind in ("min", "max"):
            bound = field[kind]
            outside = bound is not None and (value < bound if kind == "min" else value > bound)
            if outside and math.isclose(value, bound, rel_tol=1e-12, abs_tol=0):
                value = float(bound)
        low = None if field["min"] is None else (field["min"] - conversion["offset"]) / conversion["scale"]
        high = None if field["max"] is None else (field["max"] - conversion["offset"]) / conversion["scale"]
        if field["min"] is not None and value < field["min"] or field["max"] is not None and value > field["max"]:
            allowed = f"between {_display_number(low)} and {_display_number(high)}" if low is not None and high is not None else f"at least {_display_number(low)}" if low is not None else f"at most {_display_number(high)}"
            raise ValueError(f"{field['label']} must be {allowed} {unit}.")
        if field.get("exclusiveMax") and field["max"] is not None and value >= field["max"]:
            raise ValueError(f"{field['label']} must be less than {_display_number(high)} {unit}.")
        normalized[key], effective_units[key] = value, unit
    return definition, normalized, effective_units


def convert_equation_inputs(calculator_id: str, inputs: dict[str, float], input_units: dict[str, str] | None = None,
                            target_units: dict[str, str] | None = None, solve_for: str | None = None,
                            wheel_points: dict | WheelPoints | None = None) -> dict:
    """Convert values and their bounds without changing their physical meaning.

    Partial target maps retain each other field's selected source unit. This
    operation validates field ranges, but does not solve the thermodynamic
    state or decide whether a combination of properties is physically valid.
    """
    request = EquationInputConversionRequest(calculator_id=calculator_id, inputs=inputs,
                                             input_units={} if input_units is None else input_units,
                                             target_units={} if target_units is None else target_units, solve_for=solve_for,
                                             wheel_points=wheel_points)
    definition, normalized, source_units = _normalize_inputs(request)
    expected = {field["key"] for field in definition["inputs"]}
    if set(request.target_units) - expected:
        raise ValueError("Unknown target_units fields: " + ", ".join(sorted(set(request.target_units) - expected)) + ".")
    converted, units, constraints = {}, {}, {}
    for field in definition["inputs"]:
        key = field["key"]
        unit = request.target_units.get(key, source_units[key])
        if unit not in field["unit_conversions"]:
            raise ValueError(f"Unsupported target unit '{unit}' for {field['label']}. Allowed units: {', '.join(field['units'])}.")
        conversion = field["unit_conversions"][unit]
        converted[key] = (normalized[key] - conversion["offset"]) / conversion["scale"]
        if not math.isfinite(converted[key]):
            raise ValueError(f"{field['label']} does not convert to a finite value.")
        units[key] = unit
        # Preserve enough digits for a client to resubmit the displayed bound.
        # Twelve significant digits can exceed the normalization tolerance.
        constraints[key] = {bound: None if field[bound] is None else float(f"{(field[bound] - conversion['offset']) / conversion['scale']:.15g}")
                            for bound in ("min", "max")}
        constraints[key]["unit"] = unit
        if field.get("exclusiveMax"):
            constraints[key]["exclusiveMax"] = True
    return {"calculator_id": calculator_id, "solve_for": solve_for, "inputs": converted, "input_units": units,
            **({"wheel_points": request.wheel_points.model_dump()} if request.wheel_points is not None else {}),
            "normalized_inputs": normalized, "normalized_input_units": {field["key"]: field["unit"] for field in definition["inputs"]},
            "constraints": constraints}


def calculate_equation(request: EquationCalculationRequest | dict) -> dict:
    request = EquationCalculationRequest.model_validate(request)
    definition, normalized, effective_units = _normalize_inputs(request)
    handler_values, resolved_states = _resolve_state_inputs(definition, normalized)
    if definition.get("wheel_station_options"):
        handler_values["_wheel_points"] = (request.wheel_points or WheelPoints()).model_dump()
    handler = _INVERSE_HANDLERS.get((request.calculator_id, request.solve_for), _HANDLERS[request.calculator_id])
    calculated = handler(handler_values)
    rows, substitution = calculated[:2]
    process_result = calculated[2] if len(calculated) == 3 else None
    if process_result is not None and not definition.get("wheel_station_options"):
        states = process_result["states"]
        groups = [(states[0], "stream_a_", "Stream A", "stream_a"),
                  (states[1], "stream_b_", "Stream B", "stream_b"),
                  (states[2], "mixed_", "Mixed air", "mixed")] if process_result["kind"] == "mixing" else [
                  (states[0], "entering_", "Entering air", "process"),
                  (states[-1], "leaving_", "Leaving air", "process")]
        state_rows = [row for state, prefix, label, stream in groups
                      for row in _air_state_rows(state, prefix, label, process_result["units"]["system"], stream)]
        state_keys = {row["key"] for row in state_rows}
        rows = [*state_rows, *[row for row in rows if row["key"] not in state_keys]]
    if substitution is None:
        values = "; ".join(f"{field['symbol']} = {_display_number(normalized[field['key']])} {field['unit']}" for field in definition["inputs"])
        outputs = "; ".join(f"{row['label']} = {_display_number(row['value'])} {row['unit']}" for row in rows)
        substitution = values + " → " + outputs
    unknown_outputs = set(request.output_units) - {row["key"] for row in rows}
    if unknown_outputs:
        raise ValueError("Unknown output_units fields: " + ", ".join(sorted(unknown_outputs)) + ".")
    for row in rows:
        unit = request.output_units.get(row["key"], row["native_unit"])
        if unit not in row["unit_conversions"]:
            raise ValueError(f"Unsupported output unit '{unit}' for {row['label']}. Allowed units: {', '.join(row['units'])}.")
        if unit != row["native_unit"]:
            conversion = row["unit_conversions"][unit]
            row["value"] = (row["native_value"] - conversion["offset"]) / conversion["scale"]
            if not math.isfinite(row["value"]):
                raise ValueError(f"{row['label']} does not convert to a finite value.")
            row["unit"] = unit
    engine = dict(ENGINE) if definition["method"] == "psychrolib" else {"name": {"approximation": "Fixed-coefficient HVAC approximation", "unit_conversion": "Explicit unit conversion", "balance": "Dry-air mass balance", "fluid_balance": "Liquid sensible heat balance"}[definition["method"]], "version": "1.0.0"}
    result = {"calculator_id": definition["id"], "equation_id": definition["equation_id"], "title": definition["title"],
            "solve_for": request.solve_for or definition.get("default_solve_for"), "resolved_states": resolved_states,
            "unit_system": definition["unit_system"], "method": definition["method"], "approximate": definition["approximate"],
            "formula": definition["formula"], "substitution": substitution, "inputs": dict(request.inputs),
            "input_units": dict(request.input_units), "effective_input_units": effective_units,
            "output_units": dict(request.output_units), "effective_output_units": {row["key"]: row["unit"] for row in rows},
            "normalized_inputs": normalized, "normalized_input_units": {field["key"]: field["unit"] for field in definition["inputs"]},
            "results": rows, "assumptions": list(definition["assumptions"]), "sources": list(definition["sources"]), "engine": engine}
    if process_result is not None:
        from .charts import chart_display_data, render_svg
        from .process_visuals import _in_units
        result["diagram_units"] = request.diagram_units or process_result["units"]["system"]
        result["process_diagrams"] = build_process_diagrams(process_result, unit_system=request.diagram_units)
        result["process_diagram_svg"] = render_process_svg(process_result, unit_system=request.diagram_units)
        chart_result = _in_units(process_result, request.diagram_units)
        result["psychrometric_chart_svg"] = render_svg(chart_result)
        result["psychrometric_chart_result"] = {**chart_result, **chart_display_data(chart_result), "chart_svg": result["psychrometric_chart_svg"]}
        if definition.get("wheel_station_options"):
            wheel = process_result["segments"][0]["wheel"]
            result["wheel_points"] = handler_values["_wheel_points"]
            result["wheel_states"] = {"outside_air": process_result["states"][0], "supply_outlet": process_result["states"][-1],
                                      "return_air": wheel["exhaust_inlet"], "exhaust_outlet": wheel["exhaust_outlet"]}
            result["wheel_airflows"] = {"outside_air": wheel["supply_dry_air_mass_flow"] * process_result["states"][0]["specific_volume"],
                                        "supply_outlet": wheel["supply_outlet_volume_flow"],
                                        "return_air": wheel["exhaust_dry_air_mass_flow"] * wheel["exhaust_inlet"]["specific_volume"],
                                        "exhaust_outlet": wheel["exhaust_outlet_volume_flow"]}
    return result

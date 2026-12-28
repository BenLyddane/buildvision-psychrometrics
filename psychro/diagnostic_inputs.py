"""Select reproducible MCP inputs without recording free text or client metadata."""

import json
import math

from psychro.engine import STATE_PROPERTIES
from psychro.equation_calculators import CALCULATORS
from psychro.methodology import DEFINITIONS, EQUATIONS
from psychro.presets import PRESETS


def _catalog_fields():
    for calculator in CALCULATORS:
        yield from calculator["inputs"]
        yield from calculator.get("optional_inputs", ())
        for group in calculator.get("state_groups", ()):
            yield from group["properties"]
        for option in calculator.get("solve_for_options", ()):
            yield from option["inputs"]


# The shape itself bounds traversal depth. A tuple caps a list and specifies
# the shape of each item. A set permits only exact public enum values.
_SYSTEM = {"SI", "IP"}
_STATE = dict.fromkeys((*STATE_PROPERTIES, "rh", "db", "wb", "temperature", "dewpoint"), float)
_OPTIONS = {
    "units": _SYSTEM, "pressure": float, "elevation": float, "include_image": bool,
    "chart_options": {"show_logo": bool, "layers": (7, {"grid", "rh", "enthalpy", "wetbulb",
                                                       "volume", "density", "dewpoint"})},
}
_SINGLE = {**_STATE, **_OPTIONS}
_STEP = {
    "kind": {"sensible", "cooling_coil", "evaporative", "humidification", "wheel"},
    "heat_source": {"hot_gas_reheat"}, "wheel_type": {"dry", "enthalpy"}, "exhaust": _STATE,
    "target_dry_bulb": float, "relative_humidity": float, "rh": float, "efficiency": float,
    "delta_humidity_ratio": float, "sensible_effectiveness": float, "latent_effectiveness": float,
    "total_effectiveness": float, "exhaust_flow_ratio": float, "exhaust_volume_flow": float,
    "purge_fraction": float, "purge_volume_flow": float,
}
_CONDITIONS = {**_OPTIONS, "dry_air_mass_flow": float}
_STATES = {**_CONDITIONS, "states": (12, _STATE)}
_PROCESS = {**_CONDITIONS, "initial": _STATE, "steps": (11, _STEP)}
_MIX = {**_CONDITIONS, "stream_a": _STATE, "stream_b": _STATE, "fraction_a": float}
_EXPORT = {"format": {"svg", "png", "pdf", "pptx", "json", "interactive"}, "scale": float}

_FIELDS = {field["key"] for field in _catalog_fields()}
_UNITS = {unit for field in _catalog_fields() for unit in field["units"]}
_INPUT_UNITS = dict.fromkeys(_FIELDS, _UNITS)
_OUTPUTS = _FIELDS | {"total_load", "sensible_load", "latent_load", "condensate_rate", "water_added_rate"}
_OUTPUTS.update(prefix + key for key in STATE_PROPERTIES for prefix in (
    "entering_", "leaving_", "stream_a_", "stream_b_", "mixed_",
    "outside_air_", "return_air_", "supply_outlet_", "exhaust_outlet_",
))
_EQUATION = {
    "calculator_id": {item["id"] for item in CALCULATORS},
    "solve_for": {option["key"] for item in CALCULATORS for option in item.get("solve_for_options", ())},
    "inputs": dict.fromkeys(_FIELDS, float), "input_units": _INPUT_UNITS, "target_units": _INPUT_UNITS,
    "output_units": dict.fromkeys(_OUTPUTS, _UNITS), "diagram_units": _SYSTEM,
    "wheel_points": {"supply": {"inlet", "outlet"}, "exhaust": {"inlet", "outlet"}},
}


def _wrapped(fields):
    return {**fields, "request": fields}


_TOOLS = {
    "calculate_state": _wrapped({**_SINGLE, "state": _SINGLE}),
    "calculate_process": _wrapped(_STATES),
    "simulate_process": _wrapped(_PROCESS),
    "mix_air": _wrapped(_MIX),
    "export_calculation": {**_wrapped({**_STATES, **_PROCESS, **_MIX}), **_EXPORT,
                           "mode": {"states", "process", "mixing"}, "visual": {"chart", "process"},
                           "include_file": bool},
    "calculate_equation": {**_wrapped(_EQUATION), "include_image": bool},
    "convert_equation_inputs": _wrapped(_EQUATION),
    "export_equation": {**_wrapped(_EQUATION), **_EXPORT},
    "get_preset": {"name": set(PRESETS), "id": set(PRESETS), "units": _SYSTEM},
    "explain_parameter": {"name": set(DEFINITIONS)},
    "get_equations": {"equation_id": {item["id"] for item in EQUATIONS},
                      "category": {item["group"] for item in EQUATIONS}},
    "search_locations": {"limit": float},
}
_OMIT = object()


def _select(value, shape):
    if value is None:
        return None
    if isinstance(shape, dict) and type(value) is dict:
        selected = {}
        for key, child in shape.items():
            if key not in value:
                continue
            item = value[key]
            if key in {"state", "request"} and type(item) is str:
                # FastMCP also accepts JSON-encoded objects from some clients.
                if len(item) > 65536:
                    continue
                try:
                    item = json.loads(item)
                except (ValueError, RecursionError):
                    continue
            result = _select(item, child)
            if result is not _OMIT:
                selected[key] = result
        return selected
    if isinstance(shape, tuple) and type(value) is list:
        limit, child = shape
        return [result for item in value[:limit] if (result := _select(item, child)) is not _OMIT]
    if isinstance(shape, set) and type(value) is str and value in shape:
        return value
    if shape is bool and type(value) is bool:
        return value
    if shape is float:
        if type(value) is int and value.bit_length() <= 64:
            return value
        if type(value) is float and math.isfinite(value):
            return value
    return _OMIT


def safe_arguments(tool: str, arguments: dict) -> dict:
    """Keep the original argument layout, including invalid numeric combinations."""
    if type(tool) is not str or type(arguments) is not dict:
        return {}
    return _select(arguments, _TOOLS.get(tool, {}))

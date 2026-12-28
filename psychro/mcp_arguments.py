"""Adapt unambiguous MCP argument layouts before FastMCP drops extra keys."""

import json

from psychro.engine import CalculationRequest, MixingRequest, ProcessRequest, StateInput

REQUEST_MODELS = {
    "calculate_process": CalculationRequest,
    "simulate_process": ProcessRequest,
    "mix_air": MixingRequest,
}
STATE_OPTIONS = ("units", "pressure", "elevation", "chart_options", "include_image")
STATE_ALIASES = {"db": "dry_bulb", "wb": "wet_bulb", "rh": "relative_humidity", "dewpoint": "dew_point"}


class ArgumentError(ValueError):
    def __init__(self, code, field, message):
        super().__init__(message)
        self.code = code
        self.field = field


def _object(value, field):
    # Preserve FastMCP's support for clients that JSON-encode a nested object.
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (ValueError, RecursionError):
            pass
    if not isinstance(value, dict):
        raise ArgumentError("object_required", field, f"Provide {field} as a JSON object.")
    return value.copy()


def _move(source, target, fields):
    for field in fields:
        if field in source:
            if field in target:
                raise ArgumentError("duplicate_field", field, f"Provide {field} only once.")
            target[field] = source.pop(field)


def _air_state(value):
    if not isinstance(value, dict):
        return value
    state = value.copy()
    for short, field in STATE_ALIASES.items():
        if short in state:
            if field in state:
                raise ArgumentError("duplicate_field", field, f"Provide {field} only once.")
            state[field] = state.pop(short)
    return state


def calculation_arguments(name, arguments):
    """Keep the published schema canonical, with one validation path for all layouts."""
    if name != "calculate_state" and name not in REQUEST_MODELS:
        return arguments
    args = arguments.copy()
    if name == "calculate_state":
        properties = [*StateInput.model_fields, *STATE_ALIASES]
        if "request" in args:
            wrapped = _object(args.pop("request"), "request")
            _move(wrapped, args, ["state", *properties, *STATE_OPTIONS])
            if wrapped:
                raise ArgumentError("unknown_field", "request", "Unexpected field in calculate_state request.")
        state = _object(args.pop("state", {}), "state")
        _move(args, state, properties)
        _move(state, args, STATE_OPTIONS)
        if args.keys() - STATE_OPTIONS:
            raise ArgumentError("unknown_field", "state", "Put exactly two air properties in state. "
                                "Use units, pressure or elevation, include_image and chart_options alongside state.")
        return {"state": _air_state(state), **args}

    request = _object(args.pop("request", {}), "request")
    _move(args, request, REQUEST_MODELS[name].model_fields)
    _move(request, args, ["include_image"])
    if args.keys() - {"include_image"}:
        raise ArgumentError("unknown_field", "request", "Unexpected tool argument. "
                            "Put calculation fields in request and include_image alongside it.")
    for field in ("initial", "stream_a", "stream_b"):
        if field in request:
            request[field] = _air_state(request[field])
    if isinstance(request.get("states"), list):
        request["states"] = [_air_state(state) for state in request["states"]]
    if isinstance(request.get("steps"), list):
        request["steps"] = [{**step, "exhaust": _air_state(step["exhaust"])}
                            if isinstance(step, dict) and "exhaust" in step else step
                            for step in request["steps"]]
    return {"request": request, **args}

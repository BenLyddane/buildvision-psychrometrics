"""Adapt unambiguous MCP argument layouts before FastMCP drops extra keys."""

from psychro.engine import CalculationRequest, MixingRequest, ProcessRequest, StateInput
from psychro.equation_calculators import EquationCalculationRequest, EquationInputConversionRequest
from psychro.json_inputs import DuplicateField, decimal_measurement, load_inputs

REQUEST_MODELS = {
    "calculate_process": CalculationRequest,
    "simulate_process": ProcessRequest,
    "mix_air": MixingRequest,
    "calculate_equation": EquationCalculationRequest,
    "convert_equation_inputs": EquationInputConversionRequest,
    "export_equation": EquationCalculationRequest,
}
EXPORT_MODELS = {"states": CalculationRequest, "process": ProcessRequest, "mixing": MixingRequest}
TOOL_OPTIONS = {
    "export_calculation": {"mode", "format", "scale", "include_file", "chart_options", "visual"},
    "export_equation": {"format", "scale"},
    "convert_equation_inputs": set(),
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
            value = load_inputs(value)
        except DuplicateField as exc:
            raise ArgumentError("duplicate_field", field, str(exc)) from None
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
    # Older clients were instructed to pass the id returned by list_presets.
    if name == "get_preset" and "id" in arguments:
        args = arguments.copy()
        if "name" in args:
            raise ArgumentError("duplicate_field", "name", "Provide the preset ID once as name.")
        args["name"] = args.pop("id")
        return args
    if name not in ("calculate_state", "export_calculation") and name not in REQUEST_MODELS:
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
        for field in ("pressure", "elevation"):
            if isinstance(args.get(field), bool):
                raise ArgumentError("number_required", field, f"Provide {field} as a number.")
            if isinstance(args.get(field), str):
                try:
                    args[field] = decimal_measurement(args[field])
                except ValueError:
                    raise ArgumentError("number_required", field, f"Provide {field} as a finite decimal number.") from None
        if args.keys() - STATE_OPTIONS:
            raise ArgumentError("unknown_field", "state", "Put exactly two air properties in state. "
                                "Use units, pressure or elevation, include_image and chart_options alongside state.")
        return {"state": _air_state(state), **args}

    request = _object(args.pop("request", {}), "request")
    options = TOOL_OPTIONS.get(name, {"include_image"})
    if name == "export_calculation":
        mode = args.get("mode")
        if not isinstance(mode, str) or mode not in EXPORT_MODELS:
            raise ArgumentError("invalid_mode", "mode", "Select export mode 'states', 'process' or 'mixing'.")
        model = EXPORT_MODELS[mode]
    else:
        model = REQUEST_MODELS[name]
    # Export's documented outer chart_options intentionally overrides the
    # request's chart options. All other calculation fields have one value.
    _move(args, request, (field for field in model.model_fields if field not in options))
    if "include_image" in options:
        _move(request, args, ["include_image"])
    if args.keys() - options:
        raise ArgumentError("unknown_field", "request", "Unexpected tool argument. "
                            "Check the input schema and put calculation fields in request.")
    if model in (EquationCalculationRequest, EquationInputConversionRequest):
        return {"request": request, **args}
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

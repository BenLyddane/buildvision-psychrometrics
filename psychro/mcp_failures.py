"""Bounded diagnostics for failed MCP tools. Never persist SDK exception text."""

import json
from pathlib import Path
from traceback import walk_tb

from pydantic import ValidationError

from psychro.diagnostic_inputs import EQUATION_FIELDS, safe_arguments
from psychro.engine import CalculationRequest, MixingRequest, ProcessRequest, ProcessStep, StateInput
from psychro.input_errors import InputError
from psychro.mcp_arguments import ArgumentError, STATE_ALIASES


FIELDS = {"request", "state", "include_image", "inputs", "input_units", "output_units",
          "diagram_units", "target_units", "wheel_points", "supply", *EQUATION_FIELDS,
          "calculator_id", "solve_for", "scale", "format", "mode", "visual", "include_file",
          "query", "limit", "name", "location_id", "layers", "show_logo", *STATE_ALIASES}
for model in (StateInput, ProcessStep, CalculationRequest, ProcessRequest, MixingRequest):
    FIELDS.update(model.model_fields)


def _path(parts):
    # Pydantic locations may include arbitrary, caller-supplied dictionary keys.
    return [part if isinstance(part, int) or part in FIELDS else "?" for part in parts[:8]]


def _source(error):
    # A source location in the deployed revision is useful even when exception
    # messages contain labels, tokens, or entire objects and must be omitted.
    source = {}
    while error.__cause__ is not None and isinstance(error.__cause__, ValueError):
        error = error.__cause__
    for frame, line in walk_tb(error.__traceback__):
        if frame.f_globals.get("__name__", "").startswith("psychro."):
            source = {"source": f"{Path(frame.f_code.co_filename).name}:{line}"}
    return source


def _rule(error, default):
    # Return fixed codes only. Some engine errors interpolate a user label.
    text = str(error)
    for prefix, code in (
        ("Provide exactly two air-state properties", "exactly_two_properties"),
        ("Dew point and humidity ratio describe", "dependent_properties"),
        ("Provide pressure or elevation", "pressure_and_elevation"),
        ("Pressure must be between", "pressure_out_of_range"),
        ("Elevation must be between", "elevation_out_of_range"),
        ("Wet-bulb temperature cannot exceed", "wet_bulb_above_dry_bulb"),
        ("Dew-point temperature cannot exceed", "dew_point_above_dry_bulb"),
        ("These conditions are below PsychroLib's minimum", "below_minimum_humidity_ratio"),
        ("The calculated air properties are inconsistent", "inconsistent_air_properties"),
        ("The calculated air streams do not conserve", "inconsistent_stream_balance"),
        ("A cooling coil cannot add moisture", "cooling_coil_adds_moisture"),
        ("A cooling coil cannot increase", "cooling_coil_increases_temperature"),
    ):
        if text.startswith(prefix):
            return code
    return default


def failure_details(error, *, known, output_error=False):
    if not known:
        return "unknown_tool", []
    if output_error:
        return "output_error", [{"code": "output_validation"}]
    if isinstance(error, ArgumentError):
        return "invalid_arguments", [{"code": error.code, "path": _path([error.field])}]
    if isinstance(error, ValidationError):
        issues = []
        for item in error.errors(include_input=False, include_url=False)[:6]:
            code = item["type"]
            context = item.get("ctx", {})
            cause = context.get("error")
            if code == "value_error":
                code = _rule(cause, code)
            paths = cause.paths if isinstance(cause, InputError) else [[]]
            for path in paths:
                issue = {"code": code, "path": _path([*item["loc"], *path])}
                # Arguments are bounded to schema limits. Retain the actual
                # array size to explain an otherwise unreproducible rejection.
                if code == "too_long" and isinstance(context.get("actual_length"), int):
                    issue["actual_length"] = context["actual_length"]
                issues.append(issue)
        return "invalid_arguments", issues[:6]
    if isinstance(error, InputError):
        issue = {"code": _rule(error, "physical_input"), **_source(error)}
        return "calculation_rejected", [{**issue, "path": _path(path)} for path in error.paths[:6]]
    if isinstance(error, ValueError):
        return "invalid_arguments", [{"code": _rule(error, "invalid_value"), **_source(error)}]
    if error is not None:
        return "internal_error", [{"code": type(error).__name__, **_source(error)}]
    return "tool_error", []


def diagnostic(tool, reason, issues, arguments):
    data = {"tool": tool, "reason": reason, "issues": issues, "arguments": safe_arguments(tool, arguments)}
    if len(json.dumps(data, allow_nan=False)) > 7400:
        data.update(arguments={}, truncated=True)
    return data

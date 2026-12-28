"""Decode calculation inputs consistently across HTTP, MCP and chart links."""

import json
import math
import re


_DECIMAL = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?")


class DuplicateField(ValueError):
    pass


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise DuplicateField("Duplicate JSON field. Provide each field only once per object.")
        result[key] = value
    return result


def decimal_measurement(value: str) -> float:
    value = value.strip()
    if not _DECIMAL.fullmatch(value):
        raise ValueError("Provide a decimal number.")
    number = float(value)
    if not math.isfinite(number) or (number == 0 and re.search("[1-9]", value.lower().partition("e")[0])):
        raise ValueError("The measurement is outside the supported numeric range.")
    return number


def load_inputs(document):
    return json.loads(document, object_pairs_hook=_unique_object,
                      parse_constant=decimal_measurement, parse_float=decimal_measurement)

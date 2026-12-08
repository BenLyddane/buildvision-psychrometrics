"""Exported diagram numbers remain meaningful at supported input extremes."""
from pathlib import Path
import re
from xml.etree import ElementTree as ET

from PIL import ImageFont
import pytest

from psychro.charts import chart_display_data, chart_geometry, render_svg
from psychro.engine import simulate_process
from psychro.presets import get_preset
from psychro.process_visuals import build_process_diagrams

NS = {"s": "http://www.w3.org/2000/svg"}


def evaluated_substitution(equation):
    expression, answer = equation["substitution"].split(" = ")
    expression = expression.replace("×", "*").replace("−", "-").replace(",", "")
    assert re.fullmatch(r"[0-9eE+*.()/\s-]+", expression)
    return eval(expression, {"__builtins__": {}}), float(answer.split(" ")[0].replace(",", ""))


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_tiny_heat_change_exports_a_nonzero_difference_that_explains_the_load(units):
    request = {"units": units, "dry_air_mass_flow": 1_000_000,
               "initial": {"dry_bulb": 25 if units == "SI" else 77, "relative_humidity": 50},
               "steps": [{"kind": "sensible", "target_dry_bulb": 25.000001 if units == "SI" else 77.0000018}]}
    result = simulate_process(request)
    diagram, = build_process_diagrams(result)
    computed, displayed = evaluated_substitution(diagram["equations"][0])
    assert computed > 0
    assert computed == pytest.approx(result["segments"][0]["total_load"], rel=.001)
    assert displayed == pytest.approx(computed, rel=.01)


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_unequal_wheel_flows_export_exhaust_balances_without_rounded_zero_transfer(units):
    request = get_preset("enthalpy_wheel", units)["request"]
    request["steps"][0]["exhaust_flow_ratio"] = 1e-6
    result = simulate_process(request)
    wheel = result["segments"][0]["wheel"]
    diagram, = build_process_diagrams(result)
    scale = 7000 if units == "IP" else 1000
    for index, property_name, factor in [(2, "enthalpy", 1), (3, "humidity_ratio", scale)]:
        computed, displayed = evaluated_substitution(diagram["equations"][index])
        expected = wheel["exhaust_outlet"][property_name] * factor
        assert computed == pytest.approx(expected, rel=.001)
        assert displayed == pytest.approx(expected, rel=.001)
        assert computed != pytest.approx(wheel["exhaust_inlet"][property_name] * factor, rel=.001)


def test_long_wide_stream_labels_fit_their_exported_cards():
    request = get_preset("heating")["request"]
    request["initial"]["label"] = "W" * 64
    result = simulate_process(request)
    diagram, = build_process_diagrams(result)
    root = ET.fromstring(diagram["svg"])
    card = root.find('.//s:g[@data-stream="inlet"]', NS)
    label = next(node for node in card.findall("s:text", NS) if (node.text or "").startswith("W" * 10))
    font = ImageFont.truetype(str(Path(__file__).parents[1] / "data/fonts/static-Inter-Regular.ttf"), 11)
    width = float(label.attrib.get("textLength", font.getlength(label.text)))
    assert width <= 212
    assert card.find("s:title", NS).text == "W" * 64


def test_purged_wheel_chart_contains_the_intermediate_core_outlet_path():
    result = simulate_process({"dry_air_mass_flow": 1,
        "initial": {"dry_bulb": 0, "relative_humidity": 10},
        "steps": [{"kind": "wheel", "wheel_type": "enthalpy",
                   "exhaust": {"dry_bulb": 20, "relative_humidity": 10},
                   "exhaust_flow_ratio": .8, "sensible_effectiveness": 1,
                   "latent_effectiveness": 1, "purge_fraction": .9}]})
    display = chart_display_data(result)
    assert min(point["dry_bulb"] for point in display["chart_display_points_si"]) == 0
    core = result["segments"][0]["wheel"]["exhaust_core_outlet"]
    assert core["dry_bulb"] < 0
    geometry = chart_geometry(result)
    assert geometry["temperature_min"] <= core["dry_bulb"]
    assert display["chart_display_grid_si"]["bounds"]["dry_bulb"][0] == geometry["temperature_min"]
    root = ET.fromstring(render_svg(result))
    path = root.find('.//s:path[@data-process-kind="wheel_exhaust"]', NS)
    coordinates = [(float(x), float(y)) for x, y in re.findall(r"[ML](-?[\d.]+),(-?[\d.]+)", path.attrib["d"])]
    for x, y in coordinates:
        assert geometry["left"] <= x <= geometry["left"] + geometry["width"]
        assert geometry["top"] <= y <= geometry["top"] + geometry["height"]

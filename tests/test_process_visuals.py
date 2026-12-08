"""Shared physical diagrams preserve the solved process and its unit basis."""
from copy import deepcopy
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest
from PIL import Image, ImageFont

from psychro.engine import calculate_process, mix_air, simulate_process
from psychro.presets import get_preset
from psychro.process_visuals import build_process_diagrams, render_process_svg
from psychro.service import render_png


def solved(name, units="SI"):
    preset = get_preset(name, units)
    return mix_air(preset["request"]) if preset["mode"] == "mixing" else simulate_process(preset["request"])


@pytest.mark.parametrize("name", ["heating", "cooling", "dehumidification", "evaporative", "humidification", "mixing", "dry_wheel", "enthalpy_wheel"])
@pytest.mark.parametrize("units", ["SI", "IP"])
def test_every_physical_process_has_portable_diagrams_and_real_equations(name, units):
    result = solved(name, units)
    unchanged = deepcopy(result)
    diagrams = build_process_diagrams(result)
    assert diagrams
    assert result == unchanged
    assert diagrams == build_process_diagrams(result)
    for diagram in diagrams:
        xml = ET.fromstring(diagram["svg"])
        assert xml.attrib["width"] == str(diagram["width"])
        assert xml.attrib["height"] == str(diagram["height"])
        assert diagram["units"]["system"] == units
        assert all(row["formula"] and row["substitution"] for row in diagram["equations"])
        assert len(diagram["streams"]) in (2, 3, 4)
        image = Image.open(BytesIO(render_png(diagram["svg"])))
        assert image.size == (diagram["width"], diagram["height"])
        assert "\u2014" not in diagram["svg"]


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_wheel_four_states_and_unequal_flow_conserve_energy_and_water(units):
    request = get_preset("enthalpy_wheel", units)["request"]
    request["steps"][0]["exhaust_flow_ratio"] = .6
    result = simulate_process(request)
    diagram, = build_process_diagrams(result)
    streams = {stream["id"]: stream for stream in diagram["streams"]}
    for property in ("enthalpy", "humidity_ratio"):
        entering = sum(stream["mass_flow"] * stream["state"][property] for stream in streams.values() if stream["role"] == "inlet")
        leaving = sum(stream["mass_flow"] * stream["state"][property] for stream in streams.values() if stream["role"] == "outlet")
        assert entering == pytest.approx(leaving, rel=1e-10, abs=1e-10)
    assert streams["supply_inlet"]["state"] == result["states"][0]
    assert streams["supply_outlet"]["state"] == result["states"][1]
    assert streams["exhaust_inlet"]["state"] == result["segments"][0]["wheel"]["exhaust_inlet"]
    assert streams["exhaust_outlet"]["state"] == result["segments"][0]["wheel"]["exhaust_outlet"]
    metrics = {metric["key"]: metric for metric in diagram["metrics"]}
    assert metrics["sensible_effectiveness"]["value"] == 75
    assert metrics["latent_effectiveness"]["value"] == 65
    assert metrics["total_load"]["value"] == result["segments"][0]["wheel"]["total_load"]
    assert "r = exhaust / supply dry-air mass = 0.6" in diagram["svg"]


@pytest.mark.parametrize("name", ["enthalpy_wheel", "cooling", "heating", "evaporative", "humidification", "mixing"])
@pytest.mark.parametrize("native,target", [("SI", "IP"), ("IP", "SI")])
def test_requested_display_units_match_equivalent_engine_calculation(name, native, target):
    source = solved(name, native)
    original = deepcopy(source)
    converted = build_process_diagrams(source, unit_system=target)
    expected = build_process_diagrams(solved(name, target))
    assert source == original
    for actual, reference in zip(converted, expected):
        assert actual["units"] == reference["units"]
        for stream, expected_stream in zip(actual["streams"], reference["streams"]):
            assert stream["mass_flow"] == pytest.approx(expected_stream["mass_flow"])
            for property in ("dry_bulb", "wet_bulb", "dew_point", "humidity_ratio", "relative_humidity", "enthalpy", "density", "specific_volume"):
                assert stream["state"][property] == pytest.approx(expected_stream["state"][property])
        for metric, expected_metric in zip(actual["metrics"], reference["metrics"]):
            assert metric["value"] == pytest.approx(expected_metric["value"], abs=1e-5)
            assert metric["unit"] == expected_metric["unit"]
    svg = render_process_svg(source, unit_system=target)
    ET.fromstring(svg)
    assert ("°F" if target == "IP" else "°C") in svg
    assert ("°C" if target == "IP" else "°F") not in svg


def test_missing_flow_is_not_replaced_with_zero_or_a_nominal_flow():
    request = get_preset("enthalpy_wheel")["request"]
    request.pop("dry_air_mass_flow")
    diagram, = build_process_diagrams(simulate_process(request))
    assert all(stream["mass_flow"] is None for stream in diagram["streams"])
    assert [row["value"] for row in diagram["metrics"][-2:]] == [None, None]
    assert "Airflow not supplied" in diagram["svg"]
    assert "Flow required" in diagram["svg"]
    assert all("Flow required kW" not in row["substitution"] for row in diagram["equations"])


def test_custom_state_sequence_is_not_mislabeled_as_a_coil():
    result = calculate_process({"states": [{"dry_bulb": 18, "relative_humidity": 40}, {"dry_bulb": 25, "relative_humidity": 50}]})
    diagram, = build_process_diagrams(result)
    assert diagram["kind"] == "connection"
    assert "without assuming a particular piece of equipment" in diagram["note"]
    assert "supply airflow for Q" in diagram["equations"][0]["substitution"]


def test_single_state_has_no_equipment_or_process_equation():
    result = calculate_process({"states": [{"dry_bulb": 18, "relative_humidity": 40}]})
    assert build_process_diagrams(result) == []
    assert render_process_svg(result) == ""


def test_stacked_svg_has_unique_ids_and_correct_height():
    result = solved("cooling")
    diagrams = build_process_diagrams(result)
    root = ET.fromstring(render_process_svg(result))
    assert int(root.attrib["height"]) == sum(row["height"] for row in diagrams) + 20
    ids = [node.attrib["id"] for node in root.iter() if "id" in node.attrib]
    assert len(ids) == len(set(ids))


def test_input_labels_cannot_inject_svg_markup_or_xml_control_characters():
    result = solved("heating")
    result["states"][0]["label"] = '</title><script>alert("x")</script><title>\x00 & café'
    diagram, = build_process_diagrams(result)
    root = ET.fromstring(diagram["svg"])
    assert not list(root.iter("{http://www.w3.org/2000/svg}script"))
    assert '<script>' not in diagram["svg"]
    assert '&lt;script&gt;' in diagram["svg"]
    assert '\x00' not in diagram["svg"]


def test_invalid_diagram_units_are_rejected():
    with pytest.raises(ValueError, match="SI or IP"):
        build_process_diagrams(solved("heating"), "Kelvin")


def test_small_wheel_ratio_and_flow_remain_nonzero_in_the_displayed_equations():
    request = get_preset("enthalpy_wheel")["request"]
    request["dry_air_mass_flow"] = 1e-8
    request["steps"][0]["exhaust_flow_ratio"] = 1e-6
    result = simulate_process(request)
    diagram, = build_process_diagrams(result)
    assert all(stream["mass_flow"] > 0 for stream in diagram["streams"])
    assert "r = exhaust / supply dry-air mass = 1.000e-06" in diagram["subtitle"]
    assert "1.000e-08 kg dry air/s" in diagram["svg"]
    assert "1.000e-14 kg dry air/s" in diagram["svg"]
    assert all("/ 1.000e-06 =" in equation["substitution"] for equation in diagram["equations"][2:])
    texts = ["".join(node.itertext()) for node in ET.fromstring(diagram["svg"]).iter("{http://www.w3.org/2000/svg}text")]
    assert not any(text.startswith("0 kg dry air/s") for text in texts)
    assert "0 kW" not in texts
    assert "0 kg/h" not in texts


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_maximum_supported_airflow_loads_fit_metric_tiles(units):
    request = get_preset("enthalpy_wheel")["request"]
    request["dry_air_mass_flow"] = 1_000_000
    diagram, = build_process_diagrams(simulate_process(request), units)
    root = ET.fromstring(diagram["svg"])
    # Measure the rendered metric lines with the actual bundled typeface,
    # including the conversion to the larger IP rates, at their SVG font size.
    metric_lines = [node for node in root.iter("{http://www.w3.org/2000/svg}text") if node.attrib.get("y") == "503"]
    assert len(metric_lines) == 4
    font_path = Path(__file__).parents[1] / "data/fonts/static-Inter-Semibold.ttf"
    for node in metric_lines:
        font = ImageFont.truetype(str(font_path), int(node.attrib["font-size"]))
        assert font.getlength("".join(node.itertext())) <= 225
    assert "e+" in "".join(metric_lines[2].itertext())
    image = Image.open(BytesIO(render_png(diagram["svg"])))
    assert image.size == (1120, diagram["height"])

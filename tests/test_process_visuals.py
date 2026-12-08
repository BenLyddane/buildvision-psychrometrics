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
    assert "Equipment: unspecified" in diagram["note"]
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


@pytest.mark.parametrize("wheel_type", ["dry", "enthalpy"])
@pytest.mark.parametrize("units", ["SI", "IP"])
def test_purge_diagram_four_station_flows_and_core_mixing_balances(wheel_type, units):
    request = get_preset(f"{wheel_type}_wheel", units)["request"]
    request["steps"][0].update(purge_fraction=.1, exhaust_flow_ratio=.8)
    result = simulate_process(request)
    original = deepcopy(result)
    diagram, = build_process_diagrams(result)
    wheel = result["segments"][0]["wheel"]
    streams = {stream["id"]: stream for stream in diagram["streams"]}
    assert streams["supply_outlet"]["mass_flow"] == pytest.approx(wheel["supply_outlet_dry_air_mass_flow"])
    assert streams["exhaust_outlet"]["mass_flow"] == pytest.approx(wheel["exhaust_outlet_dry_air_mass_flow"])
    assert streams["supply_outlet"]["volume_flow"] == pytest.approx(wheel["supply_outlet_volume_flow"])
    assert streams["exhaust_outlet"]["volume_flow"] == pytest.approx(wheel["exhaust_outlet_volume_flow"])
    for property in (None, "enthalpy", "humidity_ratio"):
        entering = sum(s["mass_flow"] * (s["state"][property] if property else 1) for s in streams.values() if s["role"] == "inlet")
        leaving = sum(s["mass_flow"] * (s["state"][property] if property else 1) for s in streams.values() if s["role"] == "outlet")
        assert entering == pytest.approx(leaving, abs=1e-10)
    assert len(diagram["equations"]) == 8
    assert diagram["equations"][2]["label"] == "Core exhaust enthalpy"
    assert diagram["equations"][4]["label"] == "Exhaust enthalpy after purge mixing"
    assert diagram["purge"]["mass_flow"] == wheel["purge_dry_air_mass_flow"]
    assert "Purge to exhaust:" in diagram["svg"]
    assert "Gross core recovery" in diagram["svg"] and "Delivered recovery" in diagram["svg"]
    assert "Additional purge-sector exchange" in diagram["note"]
    image = Image.open(BytesIO(render_png(diagram["svg"])))
    assert image.size == (1120, 1068)
    assert result == original


@pytest.mark.parametrize("native,target", [("SI", "IP"), ("IP", "SI")])
def test_purge_and_downstream_diagrams_match_native_unit_solves(native, target):
    def request(units):
        value = get_preset("enthalpy_wheel", units)["request"]
        value["steps"][0].update(purge_fraction=.12, exhaust_flow_ratio=.8)
        value["steps"].append({"kind": "cooling_coil", "target_dry_bulb": 55.4 if units == "IP" else 13, "relative_humidity": 95})
        return value
    source = simulate_process(request(native))
    expected = simulate_process(request(target))
    actual_diagrams = build_process_diagrams(source, target)
    expected_diagrams = build_process_diagrams(expected)
    for actual, reference in zip(actual_diagrams, expected_diagrams):
        for stream, expected_stream in zip(actual["streams"], reference["streams"]):
            assert stream["mass_flow"] == pytest.approx(expected_stream["mass_flow"])
            assert stream.get("volume_flow") == pytest.approx(expected_stream.get("volume_flow"))
        for metric, expected_metric in zip(actual["metrics"], reference["metrics"]):
            assert metric["value"] == pytest.approx(expected_metric["value"], abs=1e-5)
        assert actual["equations"] == reference["equations"]
    for key in ("mass_flow", "volume_flow", "fraction"):
        assert actual_diagrams[0]["purge"][key] == pytest.approx(expected_diagrams[0]["purge"][key])
    downstream = actual_diagrams[1]
    assert downstream["streams"][0]["mass_flow"] == pytest.approx(expected["dry_air_mass_flow"] * .88)
    assert downstream["streams"][0]["mass_flow"] == pytest.approx(actual_diagrams[0]["streams"][1]["mass_flow"])


def test_zero_purge_diagram_has_no_diversion_branch():
    request = get_preset("enthalpy_wheel")["request"]
    omitted, = build_process_diagrams(simulate_process(request))
    request["steps"][0]["purge_fraction"] = 0
    explicit, = build_process_diagrams(simulate_process(request))
    assert omitted == explicit
    assert 'class="process-purge"' not in explicit["svg"]


def test_mixing_draws_two_distinct_inlet_paths_with_the_solved_shares():
    request = get_preset('mixing')['request']
    request['fraction_a'] = .3
    diagram, = build_process_diagrams(mix_air(request))
    root = ET.fromstring(diagram['svg'])
    branches = [node for node in root.iter() if node.attrib.get('class') == 'process-flow-branch']
    assert {node.attrib['data-stream']: float(node.attrib['data-fraction']) for node in branches} == pytest.approx({'stream_a': .3, 'stream_b': .7})
    for branch in branches:
        # Both inputs have a visible arrowhead, instead of a single arrow
        # wrongly presenting two inputs as sequential state changes.
        assert any(node.tag.endswith('path') and node.attrib.get('fill') not in (None, 'none') for node in branch)
    assert 'A + B → M' in diagram['svg']
    assert 'ONE MIXED STREAM' in diagram['svg']
    assert [stream['role'] for stream in diagram['streams']] == ['inlet', 'inlet', 'outlet']


def test_wheel_has_separate_supply_and_return_roles_and_a_circular_rotor():
    diagram, = build_process_diagrams(solved('enthalpy_wheel'))
    streams = {stream['id']: stream for stream in diagram['streams']}
    assert streams['supply_inlet']['label'] == 'Outside air (OA)'
    assert streams['supply_outlet']['label'] == 'Supply outlet (SA)'
    assert streams['exhaust_inlet']['label'] == 'Return air inlet (RA)'
    assert streams['exhaust_outlet']['label'] == 'Exhaust outlet (EA)'
    root = ET.fromstring(diagram['svg'])
    assert any(float(node.attrib.get('r', 0)) >= 120 for node in root.iter('{http://www.w3.org/2000/svg}circle'))
    assert 'separately' in diagram['description']
    assert 'HEAT' in diagram['svg'] and 'VAPOR' in diagram['svg']
    dry, = build_process_diagrams(solved('dry_wheel'))
    assert 'VAPOR' not in dry['svg']


def test_zero_change_process_descriptions_do_not_claim_heat_or_evaporation():
    initial = {'dry_bulb': 24, 'relative_humidity': 40}
    sensible, = build_process_diagrams(simulate_process({'initial': initial, 'steps': [{'kind': 'sensible', 'target_dry_bulb': 24}]}))
    assert 'No sensible heat change' in sensible['svg']
    evaporative, = build_process_diagrams(simulate_process({'initial': initial, 'steps': [{'kind': 'evaporative', 'efficiency': 0}]}))
    assert 'No evaporative change' in evaporative['svg']
    cooling, = build_process_diagrams(simulate_process({'initial': initial, 'steps': [{'kind': 'cooling_coil', 'target_dry_bulb': 24, 'relative_humidity': 40}]}))
    assert cooling['title'] == 'Cooling coil'
    assert 'No condensate' in cooling['svg']

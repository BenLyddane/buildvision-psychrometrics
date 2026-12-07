"""Test chart geometry against physical equations, not screenshot similarity."""
import math
import re
import xml.etree.ElementTree as ET

import psychrolib as psy
import pytest

from psychro.charts import chart_geometry, render_svg
from psychro.engine import calculate_process

NS = {"s": "http://www.w3.org/2000/svg"}


def result_for(t=25, rh=50, pressure=101.325, units="SI"):
    return calculate_process({"states": [{"dry_bulb": t, "relative_humidity": rh}], "units": units, "pressure": pressure})


def unproject(x, y, geometry):
    t = geometry["temperature_min"] + (x - geometry["left"]) / geometry["width"] * (geometry["temperature_max"] - geometry["temperature_min"])
    w = (geometry["top"] + geometry["height"] - y) / geometry["height"] * geometry["humidity_ratio_max"]
    return t, max(0, w)


def path_points(node):
    return [(float(x), float(y)) for x, y in re.findall(r"[ML](-?[\d.]+),(-?[\d.]+)", node.attrib["d"])]


def test_standard_limits_aspect_ratio_and_precise_state_mapping():
    result = result_for()
    g = chart_geometry(result)
    assert (g["temperature_min"], g["temperature_max"], g["humidity_ratio_max"]) == (0, 50, .030)
    assert g["width"] / g["height"] == pytest.approx(1.753846, abs=.000001)
    svg = ET.fromstring(render_svg(result))
    assert svg.attrib["preserveAspectRatio"] == "xMidYMid meet"
    marker = svg.find('.//s:circle[@data-state-marker="true"]', NS)
    t, w = unproject(float(marker.attrib["cx"]), float(marker.attrib["cy"]), g)
    assert t == pytest.approx(25, abs=.00003)
    assert w == pytest.approx(result["states"][0]["humidity_ratio"], abs=3e-8)


def test_equivalent_si_and_ip_states_have_identical_physical_positions():
    si = result_for(25, 50)
    ip = result_for(77, 50, pressure=101325 / 6894.757293168, units="IP")
    a = ET.fromstring(render_svg(si)).find('.//s:circle[@data-state-marker="true"]', NS)
    b = ET.fromstring(render_svg(ip)).find('.//s:circle[@data-state-marker="true"]', NS)
    assert (a.attrib["cx"], a.attrib["cy"]) == (b.attrib["cx"], b.attrib["cy"])
    assert "Btu/lb dry air, SI reference" in render_svg(ip)


@pytest.mark.parametrize("pressure", [101.325, 83.5, 55])
def test_all_rh_curves_and_saturation_are_psychrolib_coordinates(pressure):
    result = result_for(25, 50, pressure=pressure)
    g = chart_geometry(result)
    svg = ET.fromstring(render_svg(result))
    curves = svg.findall('.//s:path[@data-family="rh"]', NS)
    assert len(curves) == 10
    assert [int(curve.attrib["data-value-si"]) for curve in curves] == list(range(10, 101, 10))
    for curve in curves:
        rh = float(curve.attrib["data-value-si"]) / 100
        for x, y in path_points(curve)[::17]:
            t, w = unproject(x, y, g)
            assert w == pytest.approx(psy.GetHumRatioFromRelHum(t, rh, pressure * 1000), abs=4e-8)
    assert len(svg.findall('.//s:text[@data-scale="rh"]', NS)) == 10


@pytest.mark.parametrize("family", ["enthalpy", "wetbulb", "volume", "density"])
def test_labelled_engineering_families_follow_exact_equations(family):
    result = result_for()
    g = chart_geometry(result)
    svg = ET.fromstring(render_svg(result))
    curves = svg.findall(f'.//s:path[@data-family="{family}"]', NS)
    labels = svg.findall(f'.//s:text[@data-scale="{family}"]', NS)
    assert len(curves) >= 5
    assert len(labels) >= 4
    for curve in curves:
        reference = float(curve.attrib["data-value-si"])
        for x, y in path_points(curve)[::23]:
            t, w = unproject(x, y, g)
            if family == "enthalpy":
                actual = psy.GetMoistAirEnthalpy(t, w) / 1000
                tolerance = .0002
            elif family == "wetbulb":
                # At the freezing boundary PsychroLib switches ice/liquid
                # formulations. Validate the defining T/Wb -> W equation,
                # rather than assuming its piecewise inverse is unique there.
                actual = w
                reference = psy.GetHumRatioFromTWetBulb(t, float(curve.attrib["data-value-si"]), 101325)
                tolerance = 4e-8
            elif family == "volume":
                actual = psy.GetMoistAirVolume(t, w, 101325)
                tolerance = .000002
            else:
                actual = psy.GetMoistAirDensity(t, w, 101325)
                tolerance = .000002
            assert actual == pytest.approx(reference, abs=tolerance)


def test_pressure_changes_saturation_in_the_correct_direction():
    humidities = []
    for pressure in [101.325, 83.5]:
        result = result_for(25, 50, pressure=pressure)
        curve = ET.fromstring(render_svg(result)).find('.//s:path[@data-family="rh"][@data-value-si="100"]', NS)
        samples = [unproject(x, y, chart_geometry(result)) for x, y in path_points(curve)]
        humidities.append(min(samples, key=lambda item: abs(item[0] - 25))[1])
    assert humidities[1] > humidities[0]
    assert humidities[0] == pytest.approx(.020081, abs=.000002)


def test_optional_density_and_dewpoint_scales_and_fixed_size_arrows():
    svg = ET.fromstring(render_svg(result_for()))
    for name in ["density", "dewpoint"]:
        layer = svg.find(f'.//s:g[@data-layer="{name}"]', NS)
        assert layer.attrib["style"] == "display:none"
        assert svg.findall(f'.//s:text[@data-scale="{name}"]', NS)
    marker = svg.find('.//s:marker[@id="flow-arrow"]', NS)
    assert marker.attrib["markerUnits"] == "userSpaceOnUse"
    assert int(marker.attrib["markerWidth"]) == 9


def test_expands_only_for_outside_states_and_maintains_linear_mapping():
    base = chart_geometry(result_for(10, 20))
    another = chart_geometry(result_for(40, 20))
    assert base == another
    cold = chart_geometry(result_for(-15, 50))
    assert cold["temperature_min"] < -15
    assert cold["temperature_max"] == 50
    assert cold["humidity_ratio_max"] == .030
    hot = chart_geometry(result_for(60, 50))
    assert hot["temperature_max"] > 60
    assert hot["humidity_ratio_max"] > .030


def test_twelve_states_and_long_title_have_separate_legend_region():
    result = calculate_process({"title": "W" * 100, "states": [{"label": f"Air state {i}", "dry_bulb": 20+i, "relative_humidity": 50} for i in range(12)]})
    svg = ET.fromstring(render_svg(result))
    assert len(svg.findall('.//s:g[@data-state-index]', NS)) == 12
    title = next(node for node in svg.findall('.//s:text', NS) if node.text == "W"*100)
    assert title.attrib["textLength"] == "1270"
    assert float(svg.attrib["height"]) > chart_geometry(result)["top"] + chart_geometry(result)["height"] + 200


def test_selected_layers_control_curves_scales_and_keys_together():
    result = result_for()
    result["chart_options"] = {"layers": ["grid", "density", "dewpoint"]}
    svg = ET.fromstring(render_svg(result))
    for node in svg.findall('.//s:g[@data-layer]', NS):
        family = node.attrib["data-layer"]
        hidden = node.attrib.get("style") == "display:none"
        assert hidden == (family not in {"grid", "density", "dewpoint", "process"})


def test_xml_control_characters_in_public_labels_do_not_break_exports():
    result = calculate_process({"title": "Air\x00process", "states": [{"label": "State\x07one", "dry_bulb": 25, "relative_humidity": 50}]})
    svg = render_svg(result)
    ET.fromstring(svg)
    assert "\x00" not in svg and "\x07" not in svg


def test_hiding_logo_retains_toggle_hooks_without_changing_geometry():
    result = result_for()
    branded = ET.fromstring(render_svg(result))
    base = chart_geometry(result)
    result["chart_options"] = {"show_logo": False}
    unbranded_text = render_svg(result)
    unbranded = ET.fromstring(unbranded_text)
    geometry = chart_geometry(result)
    logo_groups = unbranded.findall('.//s:g[@data-chart-logo]', NS)
    assert len(logo_groups) == 2
    assert all(node.attrib.get("style") == "display:none" for node in logo_groups)
    assert all("style" not in node.attrib for node in branded.findall('.//s:g[@data-chart-logo]', NS))
    assert "Barometric pressure" in unbranded_text
    assert float(unbranded.attrib["height"]) == float(branded.attrib["height"])
    assert geometry["width"] == base["width"] and geometry["height"] == base["height"]
    marker = unbranded.find('.//s:circle[@data-state-marker="true"]', NS)
    t, w = unproject(float(marker.attrib["cx"]), float(marker.attrib["cy"]), geometry)
    assert t == pytest.approx(25, abs=.00003)
    assert w == pytest.approx(result["states"][0]["humidity_ratio"], abs=3e-8)

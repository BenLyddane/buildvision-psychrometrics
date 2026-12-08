"""Both wheel streams share a chart without becoming a serial air process."""
from copy import deepcopy
from io import BytesIO
from xml.etree import ElementTree as ET

import pytest
from pptx import Presentation
from pypdf import PdfReader

from psychro.charts import chart_display_data, chart_geometry, render_svg
from psychro.engine import ProcessRequest, simulate_process
from psychro.exports import render_report, render_slides
from psychro.presets import get_preset
from psychro.process_visuals import build_process_diagrams
from psychro.service import execute

NS = {"s": "http://www.w3.org/2000/svg"}


def total_request(units="SI", purge=0):
    request = get_preset("enthalpy_wheel", units)["request"]
    step = request["steps"][0]
    del step["sensible_effectiveness"], step["latent_effectiveness"]
    step.update(total_effectiveness=.72, purge_fraction=purge)
    return request


@pytest.mark.parametrize("units", ["SI", "IP"])
@pytest.mark.parametrize("purge", [0, .08])
def test_chart_adds_return_and_exhaust_without_changing_process_chain(units, purge):
    result = simulate_process(total_request(units, purge))
    original = deepcopy(result)
    display = chart_display_data(result)
    assert result == original
    assert len(result["states"]) == 2
    assert len(display["chart_states"]) == 4
    assert len(display["chart_display_paths_si"]) == 2
    outside, supply, returned, exhausted = display["chart_display_points_si"]
    assert outside["color"] == supply["color"] != returned["color"] == exhausted["color"]
    path = display["chart_display_paths_si"][-1]
    assert (path["from"], path["to"], path["stream"]) == (2, 3, "exhaust")
    assert path["points"][0]["dry_bulb"] == pytest.approx(returned["dry_bulb"])
    assert path["points"][-1]["humidity_ratio"] == exhausted["humidity_ratio"]
    for key, expected in (("enthalpy", result["segments"][0]["wheel"]["exhaust_outlet"]["enthalpy"]),
                          ("dry_bulb", result["segments"][0]["wheel"]["exhaust_outlet"]["dry_bulb"])):
        value = display["chart_states"][-1][key]
        assert value == expected
    svg = ET.fromstring(render_svg(result))
    assert len(svg.findall('.//s:g[@data-state-index]', NS)) == 4
    exhaust_line = svg.find('.//s:path[@data-process-kind="wheel_exhaust"]', NS)
    assert exhaust_line.attrib["stroke"] == "#0E7490"
    assert exhaust_line.attrib["stroke-dasharray"] == "7 4"
    assert "Return air (RA)" in exhaust_line.attrib["data-value"]


def test_chart_bounds_include_return_stream_outside_supply_range():
    request = total_request()
    request["initial"] = {"dry_bulb": 24, "humidity_ratio": .002}
    request["steps"][0].update(total_effectiveness=0, exhaust={"dry_bulb": -20, "humidity_ratio": .0001})
    result = simulate_process(request)
    geometry = chart_geometry(result)
    assert min(point["dry_bulb"] for point in result["chart_points_si"]) == 24
    assert geometry["temperature_min"] <= -20
    assert chart_display_data(result)["chart_display_grid_si"]["bounds"]["dry_bulb"][0] <= -20


def test_multiple_wheels_keep_independent_return_paths_and_downstream_indexes():
    request = total_request()
    request["steps"].extend([{"kind": "sensible", "target_dry_bulb": 30}, deepcopy(request["steps"][0])])
    result = simulate_process(request)
    display = chart_display_data(result)
    assert len(result["states"]) == 4
    assert len(display["chart_states"]) == 8
    exhaust_paths = [path for path in display["chart_display_paths_si"] if path.get("stream") == "exhaust"]
    assert [(path["from"], path["to"]) for path in exhaust_paths] == [(4, 5), (6, 7)]
    assert [(segment["from"], segment["to"]) for segment in result["segments"]] == [(0, 1), (1, 2), (2, 3)]


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_total_effectiveness_uses_one_setting_and_correct_equations_in_outputs(units):
    result = execute("process", ProcessRequest.model_validate(total_request(units)), "https://example.test")
    assert len(result["chart_states"]) == 4
    diagram, = build_process_diagrams(result)
    metrics = {row["key"]: row for row in diagram["metrics"]}
    assert metrics["total_effectiveness"]["value"] == 72
    assert "sensible_effectiveness" not in metrics and "latent_effectiveness" not in metrics
    assert diagram["equations"][0]["formula"].startswith("hₛ,out")
    assert "assumed εₗ = εₜ" in diagram["equations"][1]["label"]
    assert "Total mode" in diagram["note"]
    pdf = PdfReader(BytesIO(render_report(result)))
    report_text = "\n".join(page.extract_text() for page in pdf.pages)
    assert "Total effectiveness: 72.0%" in report_text
    assert "Sensible effectiveness: 72.0%" not in report_text
    assert "Moisture effectiveness is assumed equal to total" in report_text
    slides = Presentation(BytesIO(render_slides(result)))
    slide_text = "\n".join(shape.text for slide in slides.slides for shape in slide.shapes if shape.has_text_frame)
    assert "Total effectiveness: 72.0%" in slide_text

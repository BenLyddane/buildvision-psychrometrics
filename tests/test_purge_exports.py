"""Purge diagrams and editable report tables retain the four-station balance."""
from io import BytesIO

import pytest
from pptx import Presentation
from pypdf import PdfReader

from psychro.engine import ProcessRequest
from psychro.exports import _wheel_state_rows, render_report, render_slides
from psychro.presets import get_preset
from psychro.service import execute


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_purge_reports_and_slides_show_final_flows_and_delivered_recovery(units):
    request = get_preset("enthalpy_wheel", units)["request"]
    request["steps"][0].update(purge_fraction=.1, exhaust_flow_ratio=.8)
    result = execute("process", ProcessRequest(**request))
    wheel = result["segments"][0]["wheel"]
    rows = _wheel_state_rows(result, result["segments"][0])
    masses = [float(value.replace(",", "")) for value in rows[-2][1:]]
    volumes = [float(value.replace(",", "")) for value in rows[-1][1:]]
    assert masses[1] == pytest.approx(wheel["supply_outlet_dry_air_mass_flow"], abs=.005)
    assert masses[3] == pytest.approx(wheel["exhaust_outlet_dry_air_mass_flow"], abs=.005)
    assert volumes[1] == pytest.approx(wheel["supply_outlet_volume_flow"], abs=.005)
    assert volumes[3] == pytest.approx(wheel["exhaust_outlet_volume_flow"], abs=.005)
    assert masses[1] < masses[0] and masses[3] > masses[2]
    pdf = PdfReader(BytesIO(render_report(result)))
    pdf_text = "\n".join(page.extract_text() for page in pdf.pages)
    slides = Presentation(BytesIO(render_slides(result)))
    slide_text = "\n".join(
        cell.text for slide in slides.slides for shape in slide.shapes if shape.has_table
        for row in shape.table.rows for cell in row.cells
    ) + "\n" + "\n".join(shape.text for slide in slides.slides for shape in slide.shapes if shape.has_text_frame)
    for text in (pdf_text, slide_text):
        for expected in ("Delivered supply", "Gross core", "Diverted with purge", "Actual airflow", "10.00%", "Wheel purge and delivered recovery"):
            assert expected in text
    notes = "\n".join(slide.notes_slide.notes_text_frame.text for slide in slides.slides)
    assert "Additional purge-sector exchange is neglected" in notes

"""Explicit hot gas reheat survives edits, serialization and shared diagrams."""
from copy import deepcopy
from io import BytesIO

from fastapi.testclient import TestClient
from pydantic import ValidationError
from pypdf import PdfReader
import pytest

from app import app
from psychro.engine import ProcessStep, simulate_process
from psychro.exports import render_report
from psychro.presets import get_preset
from psychro.process_visuals import build_process_diagrams


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_cooling_preset_identifies_recovered_heat_without_changing_air_side_results(units):
    request = get_preset("cooling", units)["request"]
    assert request["steps"][1]["heat_source"] == "hot_gas_reheat"
    generic = deepcopy(request)
    del generic["steps"][1]["heat_source"]
    reheat, sensible = simulate_process(request), simulate_process(generic)
    assert reheat["states"] == sensible["states"]
    assert reheat["segments"] == sensible["segments"]
    assert reheat["process_steps"][1]["heat_source"] == "hot_gas_reheat"
    diagram = build_process_diagrams(reheat)[1]
    assert diagram["title"] == "Hot gas reheat"
    assert "Recovered refrigerant heat" in diagram["subtitle"]
    assert "HGRH coil" in diagram["svg"]
    assert "compressor performance: not modeled" in diagram["note"]
    generic_diagram = build_process_diagrams(sensible)[1]
    assert generic_diagram["title"] == "Sensible heating"
    assert "HGRH coil" not in generic_diagram["svg"]
    assert generic_diagram["equations"] == diagram["equations"]


@pytest.mark.parametrize("step", [
    {"kind": "cooling_coil", "target_dry_bulb": 13, "relative_humidity": 95},
    {"kind": "evaporative", "efficiency": .8},
    {"kind": "humidification", "delta_humidity_ratio": .001},
    {"kind": "wheel", "wheel_type": "dry", "sensible_effectiveness": .7,
     "exhaust": {"dry_bulb": 22, "relative_humidity": 40}},
])
def test_hot_gas_reheat_cannot_identify_other_equipment(step):
    with pytest.raises(ValidationError, match="only supported for a sensible heating step"):
        ProcessStep.model_validate({**step, "heat_source": "hot_gas_reheat"})


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_hot_gas_reheat_rejects_cooling_but_allows_no_reheat(units):
    request = get_preset("cooling", units)["request"]
    entering = request["steps"][0]["target_dry_bulb"]
    request["steps"][1]["target_dry_bulb"] = entering - 1
    with pytest.raises(ValueError, match="hot gas reheat coil cannot decrease"):
        simulate_process(request)
    request["steps"][1]["target_dry_bulb"] = entering
    result = simulate_process(request)
    assert result["segments"][1]["total_load"] == 0


def test_edited_reheat_survives_public_recipe_round_trip_and_export_links():
    client = TestClient(app)
    response = client.post("/api/simulate", json=get_preset("cooling")["request"])
    assert response.status_code == 200
    recipe = response.json()["inputs"]
    recipe["steps"][1].update(label="Reheated supply", target_dry_bulb=24)
    response = client.post("/api/simulate", json=recipe)
    assert response.status_code == 200
    result = response.json()
    assert result["inputs"]["steps"][1]["heat_source"] == "hot_gas_reheat"
    assert result["process_steps"][1]["heat_source"] == "hot_gas_reheat"
    assert result["states"][2]["dry_bulb"] == 24
    svg = client.get(result["process_diagram_url"])
    assert svg.status_code == 200
    assert svg.text == result["process_diagram_svg"]
    assert "Hot gas reheat" in svg.text and "HGRH coil" in svg.text
    report = PdfReader(BytesIO(render_report(result)))
    assert "Hot gas reheat" in "\n".join(page.extract_text() for page in report.pages)


def test_unknown_heat_sources_are_rejected():
    with pytest.raises(ValidationError):
        ProcessStep.model_validate({"kind": "sensible", "target_dry_bulb": 22, "heat_source": "unknown"})

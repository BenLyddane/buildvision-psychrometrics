"""Independent wheel references, two-stream conservation and public contracts."""
from copy import deepcopy
from io import BytesIO
from itertools import combinations

import pytest
from fastapi.testclient import TestClient

from app import app
from psychro.engine import LB_PER_KG, STATE_PROPERTIES, ProcessRequest, calculate_state, simulate_process
from psychro.presets import get_preset
from psychro.service import decode_chart, execute


def wheel_request(wheel_type="enthalpy", **overrides):
    request = deepcopy(get_preset(f"{wheel_type}_wheel")["request"])
    request["steps"][0].update(overrides)
    return request


@pytest.mark.parametrize("wheel_type", ["dry", "enthalpy"])
@pytest.mark.parametrize("ratio", [.25, .7, 1, 1.6, 4])
@pytest.mark.parametrize("winter", [False, True])
def test_wheel_matches_effectiveness_equations_and_conserves_both_streams(wheel_type, ratio, winter):
    request = wheel_request(wheel_type, exhaust_flow_ratio=ratio)
    if winter:
        request["initial"] = {"dry_bulb": 8, "relative_humidity": 40}
        request["steps"][0]["exhaust"] = {"dry_bulb": 22, "relative_humidity": 30}
    request["dry_air_mass_flow"] = 1.7
    result = simulate_process(request)
    inlet, outlet = result["states"]
    segment = result["segments"][0]
    wheel = segment["wheel"]
    exhaust, leaving = wheel["exhaust_inlet"], wheel["exhaust_outlet"]
    cp_supply = 1.006 + 1.86 * inlet["humidity_ratio"]
    cp_exhaust = 1.006 + 1.86 * exhaust["humidity_ratio"]
    expected_t = inlet["dry_bulb"] + .75 * min(cp_supply, ratio * cp_exhaust) / cp_supply * (exhaust["dry_bulb"] - inlet["dry_bulb"])
    expected_w = inlet["humidity_ratio"] + (0 if wheel_type == "dry" else .65) * min(1, ratio) * (exhaust["humidity_ratio"] - inlet["humidity_ratio"])
    assert outlet["dry_bulb"] == pytest.approx(expected_t, abs=1e-10)
    assert outlet["humidity_ratio"] == pytest.approx(expected_w, abs=1e-14)
    for key in ("enthalpy", "humidity_ratio"):
        assert inlet[key] + ratio * exhaust[key] == pytest.approx(outlet[key] + ratio * leaving[key], rel=0, abs=1e-10)
    assert wheel["total_load"] == pytest.approx(1.7 * (outlet["enthalpy"] - inlet["enthalpy"]))
    assert wheel["exhaust_total_load"] == -wheel["total_load"]
    assert wheel["exhaust_moisture_transfer_rate"] == -wheel["moisture_transfer_rate"]
    assert wheel["sensible_load"] + wheel["latent_load"] == pytest.approx(wheel["total_load"])
    assert segment["condensate_rate"] == 0
    assert result["chart_paths_si"][0]["kind"] == "wheel"
    assert result["chart_paths_si"][0]["illustrative"] is True


@pytest.mark.parametrize("wheel_type", ["dry", "enthalpy"])
def test_zero_effectiveness_is_exact_bypass(wheel_type):
    request = wheel_request(wheel_type, sensible_effectiveness=0, latent_effectiveness=0)
    result = simulate_process(request)
    a, b = result["states"]
    wheel = result["segments"][0]["wheel"]
    for key in STATE_PROPERTIES:
        assert b[key] == pytest.approx(a[key], abs=1e-10)
        assert wheel["exhaust_outlet"][key] == pytest.approx(wheel["exhaust_inlet"][key], abs=1e-10)
    assert wheel["total_load"] == 0
    assert wheel["moisture_transfer_rate"] == 0


def test_full_effectiveness_equal_capacity_swaps_dry_air_temperatures():
    request = wheel_request("dry", sensible_effectiveness=1)
    request["initial"] = {"dry_bulb": 35, "humidity_ratio": .008}
    request["steps"][0]["exhaust"] = {"dry_bulb": 24, "humidity_ratio": .008}
    result = simulate_process(request)
    assert result["states"][1]["dry_bulb"] == 24
    assert result["segments"][0]["wheel"]["exhaust_outlet"]["dry_bulb"] == pytest.approx(35)


def test_full_latent_effectiveness_swaps_equal_mass_stream_moisture():
    request = wheel_request(latent_effectiveness=1, sensible_effectiveness=0)
    request["initial"] = {"dry_bulb": 30, "humidity_ratio": .012}
    request["steps"][0]["exhaust"] = {"dry_bulb": 30, "humidity_ratio": .008}
    result = simulate_process(request)
    assert result["states"][1]["humidity_ratio"] == pytest.approx(.008)
    assert result["segments"][0]["wheel"]["exhaust_outlet"]["humidity_ratio"] == pytest.approx(.012)


def test_no_mass_flow_still_resolves_outlets_without_inventing_loads():
    request = wheel_request()
    request.pop("dry_air_mass_flow")
    result = simulate_process(request)
    wheel = result["segments"][0]["wheel"]
    assert wheel["exhaust_outlet"]["relative_humidity"] > 0
    assert wheel["total_load"] is None
    assert wheel["moisture_transfer_rate"] is None
    assert wheel["exhaust_dry_air_mass_flow"] is None


@pytest.mark.parametrize("wheel_type", ["dry", "enthalpy"])
def test_si_ip_process_and_exhaust_are_equivalent(wheel_type):
    si = simulate_process(get_preset(f"{wheel_type}_wheel", "SI")["request"])
    ip = simulate_process(get_preset(f"{wheel_type}_wheel", "IP")["request"])
    for a, b in [(si["states"][1], ip["states"][1]),
                 (si["segments"][0]["wheel"]["exhaust_outlet"], ip["segments"][0]["wheel"]["exhaust_outlet"])]:
        assert a["dry_bulb"] == pytest.approx((b["dry_bulb"] - 32) / 1.8)
        assert a["humidity_ratio"] == b["humidity_ratio"]
        assert a["enthalpy"] == pytest.approx(b["enthalpy"] * 2.326)
    a, b = si["segments"][0]["wheel"], ip["segments"][0]["wheel"]
    assert a["total_load"] == pytest.approx(b["total_load"] / 3412.14163312794)
    assert a["moisture_transfer_rate"] == pytest.approx(b["moisture_transfer_rate"] / LB_PER_KG)


PAIRS = [pair for pair in combinations(STATE_PROPERTIES, 2) if set(pair) != {"dew_point", "humidity_ratio"}]


@pytest.mark.parametrize("pair", PAIRS)
@pytest.mark.parametrize("units", ["SI", "IP"])
@pytest.mark.parametrize("side", ["initial", "exhaust"])
def test_wheel_accepts_every_independent_air_state_pair(pair, units, side):
    request = get_preset("enthalpy_wheel", units)["request"]
    expected = simulate_process(request)
    reference = expected["states"][0] if side == "initial" else expected["segments"][0]["wheel"]["exhaust_inlet"]
    selected = {key: reference[key] for key in pair}
    if side == "initial":
        request["initial"] = selected
    else:
        request["steps"][0]["exhaust"] = selected
    result = simulate_process(request)
    assert result["states"][1]["dry_bulb"] == pytest.approx(expected["states"][1]["dry_bulb"], abs=.0001)
    assert result["states"][1]["humidity_ratio"] == pytest.approx(expected["states"][1]["humidity_ratio"], abs=1e-9)
    assert result["segments"][0]["wheel"]["exhaust_outlet"]["enthalpy"] == pytest.approx(expected["segments"][0]["wheel"]["exhaust_outlet"]["enthalpy"], abs=.0001)


@pytest.mark.parametrize("overrides", [
    {"wheel_type": "desiccant"}, {"wheel_type": None}, {"exhaust": None},
    {"sensible_effectiveness": None}, {"sensible_effectiveness": -0.1}, {"sensible_effectiveness": 1.1},
    {"latent_effectiveness": None}, {"latent_effectiveness": 1.01}, {"latent_effectiveness": float("nan")},
    {"exhaust_flow_ratio": 0}, {"exhaust_flow_ratio": -1}, {"exhaust_flow_ratio": 1e-9}, {"exhaust_flow_ratio": float("inf")},
    {"target_dry_bulb": 20}, {"efficiency": .8}, {"relative_humidity": 50}, {"delta_humidity_ratio": .001},
])
def test_wheel_rejects_missing_invalid_or_unrelated_parameters(overrides):
    with pytest.raises(ValueError):
        simulate_process(wheel_request(**overrides))


def test_dry_wheel_cannot_silently_accept_latent_transfer():
    with pytest.raises(ValueError, match="sensible heat only"):
        simulate_process(wheel_request("dry", latent_effectiveness=.1))


def test_wheel_parameters_are_not_accepted_by_other_process_types():
    with pytest.raises(ValueError, match="requires exactly"):
        simulate_process({"initial": {"dry_bulb": 24, "relative_humidity": 50},
                          "steps": [{"kind": "sensible", "target_dry_bulb": 30, "exhaust_flow_ratio": 1}]})


def test_default_exhaust_ratio_is_equal_mass_and_chain_can_continue():
    request = wheel_request()
    request["steps"][0].pop("exhaust_flow_ratio")
    request["steps"].append({"kind": "sensible", "target_dry_bulb": 30})
    result = simulate_process(request)
    assert len(result["states"]) == 3
    assert result["segments"][0]["wheel"]["exhaust_flow_ratio"] == 1
    assert "wheel" not in result["segments"][1]
    assert result["states"][1]["humidity_ratio"] == result["states"][2]["humidity_ratio"]


@pytest.mark.parametrize("side", ["supply", "exhaust"])
def test_condensing_wheel_outlets_fail_explicitly(side):
    request = wheel_request("dry", sensible_effectiveness=.9)
    request["initial"] = {"dry_bulb": 35 if side == "supply" else 0, "relative_humidity": 90}
    request["steps"][0]["exhaust"] = {"dry_bulb": 0 if side == "supply" else 35, "relative_humidity": 90}
    with pytest.raises(ValueError, match=f"Wheel {side} outlet:.*supersaturated"):
        simulate_process(request)


def test_wheel_api_and_chart_round_trip_preserve_nested_exhaust_state():
    request = wheel_request()
    response = TestClient(app).post("/api/simulate", json=request)
    assert response.status_code == 200
    original = response.json()
    mode, restored = decode_chart(original["interactive_chart_url"].rsplit("/", 1)[1])
    assert restored.steps[0].exhaust is not None
    assert execute(mode, restored, include_svg=False)["segments"] == original["segments"]


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_wheel_exports_include_both_streams_all_properties_and_transfers(units):
    from pptx import Presentation
    from pypdf import PdfReader
    from psychro.exports import render_report, render_slides

    result = execute("process", ProcessRequest.model_validate(get_preset("enthalpy_wheel", units)["request"]))
    pdf = PdfReader(BytesIO(render_report(result)))
    text = "\n".join(page.extract_text() for page in pdf.pages)
    for value in ["Enthalpy recovery wheel: step 1", "Return air inlet", "Exhaust outlet",
                  "Moist-air density", "Specific volume", "Vapor transfer", "65.0%", "Water transfer: vapor"]:
        assert value in text
    wheel_pages = [page.extract_text() for page in pdf.pages if "Enthalpy recovery wheel: step 1" in page.extract_text()]
    assert len(wheel_pages) == 1
    assert "Vapor transfer" in wheel_pages[0]
    slides = Presentation(BytesIO(render_slides(result)))
    table_text = "\n".join(cell.text for slide in slides.slides for shape in slide.shapes
                           if shape.has_table for row in shape.table.rows for cell in row.cells)
    assert "Return air inlet" in table_text and "Exhaust outlet" in table_text
    assert "Moist-air density" in table_text
    notes = "\n".join(slide.notes_slide.notes_text_frame.text for slide in slides.slides)
    assert "equal and opposite" in notes

"""Independent-input reconstruction, validation, and public API coverage."""
from itertools import combinations

import psychrolib as psy
import pytest
from fastapi.testclient import TestClient

from app import app
from psychro.engine import STATE_PROPERTIES, calculate_state, mix_air, simulate_process
from psychro.service import decode_chart, execute


INDEPENDENT_PAIRS = [pair for pair in combinations(STATE_PROPERTIES, 2)
                     if set(pair) != {"dew_point", "humidity_ratio"}]


@pytest.mark.parametrize("pair", INDEPENDENT_PAIRS)
@pytest.mark.parametrize("units", ["SI", "IP"])
@pytest.mark.parametrize("dry_bulb,wet_bulb,pressure", [(25, 18, 101325), (-15, -16, 80000), (35, 30, 90000)])
def test_every_independent_pair_reconstructs_reference_state(pair, units, dry_bulb, wet_bulb, pressure):
    # Construct a state independently, then reuse exactly the reported values
    # just as the input selectors do, including the reported wet bulb.
    w = psy.GetHumRatioFromTWetBulb(dry_bulb, wet_bulb, pressure)
    display_t = dry_bulb if units == "SI" else dry_bulb * 1.8 + 32
    reference = calculate_state({"dry_bulb": display_t, "humidity_ratio": w}, units, pressure)
    inputs = {key: reference[key] for key in pair}
    result = calculate_state({"label": "Reconstructed", **inputs}, units, pressure)
    assert result["label"] == "Reconstructed"
    assert result["dry_bulb"] == pytest.approx(reference["dry_bulb"], abs=.0001)
    assert result["humidity_ratio"] == pytest.approx(reference["humidity_ratio"], abs=2e-8)
    assert result["relative_humidity"] == pytest.approx(reference["relative_humidity"], abs=.001)
    assert result["enthalpy"] == pytest.approx(reference["enthalpy"], abs=.0001)
    assert result["specific_volume"] == pytest.approx(reference["specific_volume"], abs=.00001)
    assert result["density"] == pytest.approx(reference["density"], abs=.00001)


@pytest.mark.parametrize("inputs,message", [
    ({"relative_humidity": 50}, "exactly two"),
    ({"relative_humidity": 50, "enthalpy": 50, "specific_volume": .85}, "exactly two"),
    ({"dew_point": 10, "humidity_ratio": .008}, "same moisture"),
    ({"relative_humidity": 0, "humidity_ratio": 0}, "uniquely determine"),
    ({"relative_humidity": 50, "enthalpy": -500}, "valid air state"),
    ({"dry_bulb": 25, "specific_volume": 10}, "valid air state"),
    ({"relative_humidity": 50, "density": 0}, "greater than 0"),
    ({"specific_volume": .8, "density": float("inf")}, "finite"),
    ({"enthalpy": float("nan"), "humidity_ratio": .01}, "finite"),
        ({"wet_bulb": 90, "relative_humidity": 50}, "between -100 and 80"),
])
def test_invalid_or_dependent_pairs_fail_clearly(inputs, message):
    with pytest.raises(ValueError, match=message):
        calculate_state(inputs)


def test_zero_celsius_wet_bulb_and_matching_enthalpy_are_not_independent():
    with pytest.raises(ValueError, match="uniquely determine"):
        calculate_state({"wet_bulb": 0, "enthalpy": psy.GetSatAirEnthalpy(0, 101325) / 1000})


@pytest.mark.parametrize("key", ["enthalpy", "specific_volume", "density"])
def test_zero_relative_humidity_remains_solvable_with_thermal_properties(key):
    reference = calculate_state({"dry_bulb": 25, "relative_humidity": 0})
    result = calculate_state({"relative_humidity": 0, key: reference[key]})
    assert result["dry_bulb"] == pytest.approx(25, abs=.00001)
    assert result["humidity_ratio"] == reference["humidity_ratio"]


def test_saturation_values_can_be_reused_from_rounded_results():
    reference = calculate_state({"dry_bulb": 10, "relative_humidity": 100})
    result = calculate_state({key: reference[key] for key in ("humidity_ratio", "enthalpy")})
    assert result["dry_bulb"] == pytest.approx(10, abs=.00001)
    assert result["relative_humidity"] == pytest.approx(100, abs=.001)


@pytest.mark.parametrize("pair", INDEPENDENT_PAIRS)
@pytest.mark.parametrize("temperature,pressure", [(5, 50000), (25, 101325), (75, 101325)])
def test_all_pairs_reuse_rounded_saturated_outputs(pair, temperature, pressure):
    reference = calculate_state({"dry_bulb": temperature, "relative_humidity": 100}, pressure_pa=pressure)
    result = calculate_state({key: reference[key] for key in pair}, pressure_pa=pressure)
    assert result["dry_bulb"] == pytest.approx(temperature, abs=.0001)
    assert result["relative_humidity"] == pytest.approx(100, abs=.001)


@pytest.mark.parametrize("other", ["relative_humidity", "wet_bulb", "enthalpy", "specific_volume", "density"])
def test_zero_humidity_ratio_uses_the_existing_dry_air_floor(other):
    reference = calculate_state({"dry_bulb": 25, "humidity_ratio": 0})
    result = calculate_state({"humidity_ratio": 0, other: reference[other]})
    assert result["dry_bulb"] == pytest.approx(25, abs=.0001)
    assert result["humidity_ratio"] == reference["humidity_ratio"]


def test_reported_wet_bulb_and_enthalpy_are_reusable_near_freezing():
    pressure = 56050.92647598718
    reference = calculate_state({"dry_bulb": 13.122503478593615, "relative_humidity": 11.524355247772753}, pressure_pa=pressure)
    result = calculate_state({key: reference[key] for key in ("wet_bulb", "enthalpy")}, pressure_pa=pressure)
    assert result["dry_bulb"] == pytest.approx(reference["dry_bulb"], abs=.00001)
    assert result["humidity_ratio"] == pytest.approx(reference["humidity_ratio"], abs=1e-8)


def test_candidate_projection_does_not_accept_material_supersaturation():
    # These energy/volume measurements correspond to T=5 C, W=0.02, which is
    # materially above saturation. Projection must fail the original inputs.
    with pytest.raises(ValueError, match="valid air state"):
        calculate_state({"enthalpy": psy.GetMoistAirEnthalpy(5, .02) / 1000,
                         "specific_volume": psy.GetMoistAirVolume(5, .02, 101325)})


@pytest.mark.parametrize("pair", [("specific_volume", "density"), ("enthalpy", "density")])
def test_high_humidity_saturation_reuses_rounded_volume_and_density(pair):
    reference = calculate_state({"dry_bulb": 75, "relative_humidity": 100}, pressure_pa=50000)
    result = calculate_state({key: reference[key] for key in pair}, pressure_pa=50000)
    assert result["dry_bulb"] == pytest.approx(75, abs=.000001)
    assert result["humidity_ratio"] == pytest.approx(reference["humidity_ratio"], abs=1e-8)
    assert result["relative_humidity"] == pytest.approx(100, abs=.0001)


def test_alternative_pair_uses_pressure_and_round_trips_through_chart_link():
    reference = calculate_state({"dry_bulb": 25, "relative_humidity": 50}, pressure_pa=80000)
    response = TestClient(app).post("/api/calculate", json={"pressure": 80, "states": [
        {"label": "High altitude", "relative_humidity": 50, "enthalpy": reference["enthalpy"]}
    ]})
    assert response.status_code == 200
    result = response.json()
    assert result["states"][0]["dry_bulb"] == pytest.approx(25, abs=.00001)
    assert result["states"][0]["humidity_ratio"] == reference["humidity_ratio"]
    mode, inputs = decode_chart(result["interactive_chart_url"].rsplit("/", 1)[1])
    assert inputs.states[0].dry_bulb is None
    assert execute(mode, inputs, include_svg=False)["states"] == result["states"]


def test_process_and_mixing_accept_the_same_pair_contract():
    reference = calculate_state({"dry_bulb": 25, "relative_humidity": 50})
    initial = {key: reference[key] for key in ("dew_point", "enthalpy")}
    process = simulate_process({"initial": initial, "steps": [{"kind": "sensible", "target_dry_bulb": 30}]})
    assert process["states"][0]["dry_bulb"] == pytest.approx(25, abs=.00001)
    assert process["states"][1]["humidity_ratio"] == pytest.approx(reference["humidity_ratio"], rel=0, abs=1e-10)
    mixed = mix_air({"stream_a": initial, "stream_b": initial, "fraction_a": .5})
    assert mixed["states"][2]["dry_bulb"] == pytest.approx(25, abs=.00001)


def test_dependent_pair_is_a_public_validation_error():
    response = TestClient(app).post("/api/calculate", json={"states": [{"dew_point": 10, "humidity_ratio": .008}]})
    assert response.status_code == 422
    assert "same moisture" in response.text


@pytest.mark.parametrize("pair", INDEPENDENT_PAIRS)
@pytest.mark.parametrize("units", ["SI", "IP"])
@pytest.mark.parametrize("temperature,relative_humidity,pressure", [
    (-80, 20, 50000),
    (-60, 1, 50000),
    (75, 99, 50000),
    (80, 99, 50000),
])
def test_pairs_reuse_supported_cold_dry_and_high_humidity_states(pair, units, temperature, relative_humidity, pressure):
    display_t = temperature if units == "SI" else temperature * 1.8 + 32
    reference = calculate_state({"dry_bulb": display_t, "relative_humidity": relative_humidity}, units, pressure)
    result = calculate_state({key: reference[key] for key in pair}, units, pressure)
    assert result["dry_bulb"] == pytest.approx(display_t, rel=0, abs=.0002)
    assert result["relative_humidity"] == pytest.approx(reference["relative_humidity"], rel=0, abs=.002)
    assert result["humidity_ratio"] == pytest.approx(reference["humidity_ratio"], rel=2e-7, abs=1e-11)

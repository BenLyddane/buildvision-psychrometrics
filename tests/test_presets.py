import pytest
from psychro.presets import list_presets, get_preset
from psychro.service import MODELS, CALCULATORS


@pytest.mark.parametrize("name", [preset["id"] for preset in list_presets()])
def test_presets_are_valid_equivalent_in_both_units(name):
    results = []
    for units in ("SI", "IP"):
        preset = get_preset(name, units)
        request = MODELS[preset["mode"]].model_validate(preset["request"])
        results.append(CALCULATORS[preset["mode"]](request))
    for si, ip in zip(results[0]["states"], results[1]["states"]):
        assert si["dry_bulb"] == pytest.approx((ip["dry_bulb"] - 32) * 5 / 9, abs=1e-7)
        assert si["humidity_ratio"] == ip["humidity_ratio"]
    assert results[0]["pressure_pa"] == results[1]["pressure_pa"]


def test_mixing_preset_has_two_independent_generic_inlets_and_a_mixed_outlet():
    for units in ("SI", "IP"):
        preset = get_preset("mixing", units)
        result = CALCULATORS["mixing"](MODELS["mixing"].model_validate(preset["request"]))
        assert [state["label"] for state in result["states"]] == ["Stream A", "Stream B", "Mixed air"]


@pytest.mark.parametrize("name", [preset["id"] for preset in list_presets() if preset["mode"] == "process"])
def test_unnamed_process_outputs_use_air_state_labels_and_explicit_names_are_preserved(name):
    request = get_preset(name)["request"]
    expected = {"sensible": "Leaving air", "cooling_coil": "Cooling coil outlet", "evaporative": "Evaporatively cooled air", "humidification": "Humidified air", "wheel": "Supply outlet"}
    for step in request["steps"]:
        step["label"] = ""
    result = CALCULATORS["process"](MODELS["process"].model_validate(request))
    assert [state["label"] for state in result["states"][1:]] == ["Reheated air" if step.get("heat_source") == "hot_gas_reheat" else expected[step["kind"]] for step in request["steps"]]
    for index, step in enumerate(request["steps"]):
        step["label"] = f"AHU-2 point {index + 1}"
    result = CALCULATORS["process"](MODELS["process"].model_validate(request))
    assert [state["label"] for state in result["states"][1:]] == [step["label"] for step in request["steps"]]


def test_default_wheel_return_label_survives_request_round_trip_and_retains_custom_names():
    request = get_preset("enthalpy_wheel")["request"]
    del request["steps"][0]["exhaust"]["label"]
    model = MODELS["process"].model_validate(request)
    for payload in (model, MODELS["process"].model_validate(model.model_dump())):
        wheel = CALCULATORS["process"](payload)["segments"][0]["wheel"]
        assert wheel["exhaust_inlet"]["label"] == "Return air inlet"
        assert wheel["exhaust_outlet"]["label"] == "Exhaust outlet"
    request["steps"][0]["exhaust"]["label"] = "Level 2 return"
    wheel = CALCULATORS["process"](MODELS["process"].model_validate(request))["segments"][0]["wheel"]
    assert wheel["exhaust_inlet"]["label"] == "Level 2 return"

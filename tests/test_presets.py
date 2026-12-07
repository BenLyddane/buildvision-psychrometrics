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

"""Roundtrip checks at the wet-bulb phase change and dry-air limits."""

import psychrolib as psy
import pytest

from psychro.engine import MIN_HUM_RATIO, calculate_state, temperature_from_si


@pytest.mark.parametrize("units", ["SI", "IP"])
@pytest.mark.parametrize("dry, wet", [(5, 0), (5, -.1), (8, .1), (10, -.1)])
def test_supplied_wet_bulb_keeps_its_ice_or_water_branch(dry, wet, units):
    ratio = psy.GetHumRatioFromTWetBulb(dry, wet, 101325)
    db, wb = (temperature_from_si(t, units) for t in (dry, wet))
    for pair in ({"dry_bulb": db, "wet_bulb": wb}, {"humidity_ratio": ratio, "wet_bulb": wb}):
        result = calculate_state(pair, units)
        assert result["dry_bulb"] == pytest.approx(db, abs=1e-8)
        assert result["wet_bulb"] == pytest.approx(wb, abs=1e-8)
        assert result["humidity_ratio"] == pytest.approx(ratio, abs=1e-12)


def test_impossible_liquid_branch_is_not_clamped_to_dry_air():
    with pytest.raises(ValueError, match="below the physically possible"):
        calculate_state({"dry_bulb": 9.5, "wet_bulb": 0})


def test_cold_supersaturation_is_not_lost_in_a_fixed_absolute_tolerance():
    ratio = 1.002 * psy.GetSatHumRatio(-80, 101325)
    enthalpy = psy.GetMoistAirEnthalpy(-80, ratio) / 1000
    with pytest.raises(ValueError, match="supersaturated"):
        calculate_state({"dry_bulb": -80, "humidity_ratio": ratio})
    with pytest.raises(ValueError, match="valid air state"):
        calculate_state({"enthalpy": enthalpy, "humidity_ratio": ratio})


@pytest.mark.parametrize("state", [
    {"dry_bulb": -80, "relative_humidity": 20},
    {"dry_bulb": -80, "relative_humidity": 0},
    {"dry_bulb": -80, "humidity_ratio": 0},
    {"dry_bulb": 25, "humidity_ratio": 1e-9},
    {"dry_bulb": 25, "dew_point": -100},
    {"enthalpy": 25, "dew_point": -95},
    {"enthalpy": 25, "humidity_ratio": 1e-9},
    {"dry_bulb": 25, "enthalpy": 25.15001},
    {"relative_humidity": 0, "enthalpy": -75},
])
def test_below_floor_inputs_do_not_silently_gain_moisture(state):
    with pytest.raises(ValueError, match="minimum humidity ratio"):
        calculate_state(state)


@pytest.mark.parametrize("dry", [-79.999, 79.994])
def test_true_rh_intersection_takes_priority_over_nearby_endpoint(dry):
    reference = calculate_state({"dry_bulb": dry, "humidity_ratio": MIN_HUM_RATIO})
    replay = calculate_state({key: reference[key] for key in ("relative_humidity", "humidity_ratio")})
    assert replay["dry_bulb"] == pytest.approx(dry, abs=1e-7)


@pytest.mark.parametrize("dry, other", [(32, "dry_bulb"), (77, "specific_volume")])
def test_reported_low_pressure_ip_density_preserves_floor_on_replay(dry, other):
    reference = calculate_state({"dry_bulb": dry, "humidity_ratio": MIN_HUM_RATIO}, "IP", 50000)
    replay = calculate_state({key: reference[key] for key in (other, "density")}, "IP", 50000)
    assert replay["dry_bulb"] == pytest.approx(dry, abs=1e-7)
    assert replay["humidity_ratio"] == pytest.approx(MIN_HUM_RATIO, abs=1e-13)


@pytest.mark.parametrize("dry", [0, 25])
def test_dry_air_enthalpy_and_explicit_zero_use_the_same_floor(dry):
    reference = calculate_state({"dry_bulb": dry, "relative_humidity": 0})
    assert reference["humidity_ratio"] == MIN_HUM_RATIO
    assert calculate_state({"dry_bulb": dry, "enthalpy": 1.006 * dry}) == reference
    with pytest.raises(ValueError, match="below the dry-air enthalpy"):
        calculate_state({"dry_bulb": dry, "enthalpy": 1.006 * dry - .001})

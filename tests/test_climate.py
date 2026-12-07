"""Tests for sourced design conditions, physical meaning, and immutable storage."""

import hashlib
import json
from pathlib import Path
import sqlite3

import pytest

from psychro.climate import DATABASE, _connect, database_info, get_location, search_locations
from scripts.build_climate import build_database, parse_ddy


def test_database_coverage_and_source_vintage():
    info = database_info()
    assert info["location_count"] == 40
    assert info["condition_count"] == 200
    rows = search_locations(limit=100)
    assert len({row["country"] for row in rows}) == 9
    for row in rows:
        station = get_location(row["id"])
        assert station["source"]["design_handbook_year"] == 2009
        assert station["source"]["period"] is None
        assert len(station["source"]["sha256"]) == 64
        assert station["source"]["url"].startswith("https://energyplus-weather.s3.amazonaws.com/")
        assert 60_000 < station["pressure_pa"] <= 103_000
        cooling = [c for c in station["conditions"] if c["kind"] == "cooling"]
        heating = [c for c in station["conditions"] if c["kind"] == "heating"]
        assert [c["annual_exceedance_percent"] for c in cooling] == [0.4, 1, 2]
        assert all(c["wet_bulb_c"] <= c["dry_bulb_c"] for c in cooling)
        assert all(c["wet_bulb_c"] is None and c["humidity_type"] is None for c in heating)
        assert cooling[0]["dry_bulb_c"] >= cooling[1]["dry_bulb_c"] >= cooling[2]["dry_bulb_c"]


def test_known_design_values_from_energyplus_ddy():
    lax = get_location("los-angeles")
    summer = next(c for c in lax["conditions"] if c["id"] == "cooling-0.4")
    winter = next(c for c in lax["conditions"] if c["id"] == "heating-99.6")
    assert (summer["dry_bulb_c"], summer["wet_bulb_c"]) == (28.7, 17.9)
    assert winter["dry_bulb_c"] == 6.9
    jfk = next(c for c in get_location("new-york-jfk")["conditions"] if c["id"] == "cooling-0.4")
    assert (jfk["dry_bulb_c"], jfk["wet_bulb_c"]) == (32.1, 23.1)


def test_search_is_literal_stable_and_parameterized():
    assert search_locations("new york")[0]["id"] == "new-york-jfk"
    assert search_locations("LAX")[0]["id"] == "los-angeles"
    assert search_locations("SFO") == []  # Unknown aliases are never invented.
    assert search_locations("%") == []
    assert search_locations("_' OR 1=1 --") == []
    assert get_location("' OR 1=1 --") is None
    assert len(search_locations(limit=3)) == 3
    assert search_locations("CAN") == search_locations("can")
    with pytest.raises(ValueError):
        search_locations(limit=0)
    with pytest.raises(ValueError):
        search_locations("x" * 121)


def test_database_is_opened_read_only():
    connection = _connect()
    try:
        with pytest.raises(sqlite3.OperationalError, match="readonly"):
            connection.execute("DELETE FROM locations")
    finally:
        connection.close()


def test_offline_snapshot_rebuild_is_reproducible(tmp_path):
    snapshot = json.loads((DATABASE.parent / "locations.json").read_text())
    first, second = tmp_path / "one.sqlite3", tmp_path / "two.sqlite3"
    build_database(snapshot, first)
    build_database(snapshot, second)
    assert hashlib.sha256(first.read_bytes()).digest() == hashlib.sha256(second.read_bytes()).digest()
    connection = sqlite3.connect(first)
    try:
        assert connection.execute("SELECT count(*) FROM design_conditions").fetchone()[0] == 200
        assert connection.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    finally:
        connection.close()


def test_parser_does_not_treat_heating_assumption_as_coincident_humidity():
    # A minimal valid DDY with intentionally saturated heating design-day inputs.
    text = "! Data Source=ASHRAE 2009 Annual Design Conditions\nSite:Location, Test, 40, -73, -5, 10;\n"
    for kind, percentages in (("Clg", (0.4, 1, 2)), ("Htg", (99, 99.6))):
        for percent in percentages:
            cooling = kind == "Clg"
            name = f"Test Ann {kind} {percent:g}% Condns " + ("DB=>MWB" if cooling else "DB")
            db, wb = (30, 20) if cooling else (-10, -10)
            fields = ["SizingPeriod:DesignDay", name, "1", "21", "SummerDesignDay", str(db), "0",
                      "DefaultMultipliers", "", "Wetbulb", str(wb), "", "", "", "", "101200"]
            text += ",".join(fields) + ";\n"
    station = {"id": "test", "name": "Test", "country": "USA", "region": "NY", "url": "https://example.org/test.ddy", "weather_file": "test"}
    result = parse_ddy(station, text.encode("latin-1"))
    assert [c["wet_bulb_c"] for c in result["conditions"] if c["kind"] == "heating"] == [None, None]
    assert [c["wet_bulb_c"] for c in result["conditions"] if c["kind"] == "cooling"] == [20, 20, 20]

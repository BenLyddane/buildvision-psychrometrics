#!/usr/bin/env python3
"""Rebuild the bundled climate database from its reviewed, versioned JSON snapshot.

The default is offline. --refresh-source deliberately updates the snapshot from
the exact EnergyPlus DDY URLs in stations.json. --source-dir can parse previously
downloaded DDY files without a network connection.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
VERSION = "energyplus-ddy-2009-v1"
CATALOG_URL = "https://raw.githubusercontent.com/NREL/EnergyPlus/develop/weather/master.geojson"


def parse_ddy(station: dict, raw: bytes) -> dict:
    text = raw.decode("latin-1")
    source = re.search(r"Data Source=([^\r\n]+)", text)
    if not source:
        raise ValueError(f"Missing source attribution: {station['id']}")
    dataset = source.group(1).strip()
    if dataset != "ASHRAE 2009 Annual Design Conditions":
        raise ValueError(f"Source edition changed for {station['id']}; review and version the new dataset explicitly.")
    cleaned = "\n".join(line.split("!", 1)[0] for line in text.splitlines())
    objects = [[field.strip() for field in obj.strip().split(",")]
               for obj in cleaned.split(";") if obj.strip()]
    site = next(obj for obj in objects if obj[0].lower() == "site:location")
    latitude, longitude, timezone, elevation = map(float, site[2:6])
    conditions = []
    for obj in objects:
        if obj[0].lower() != "sizingperiod:designday":
            continue
        cooling = re.search(r"Ann Clg ([\d.]+)% Condns DB=>MWB$", obj[1])
        heating = re.search(r"Ann Htg ([\d.]+)% Condns DB$", obj[1])
        if not (cooling or heating):
            continue
        kind = "cooling" if cooling else "heating"
        pct = float((cooling or heating).group(1))
        dry_bulb = float(obj[5])
        # Heating DDYs set WB = DB as a sizing assumption. This is not a
        # coincident humidity statistic and must not be used as one.
        wet_bulb = float(obj[10]) if cooling and obj[9] == "Wetbulb" else None
        if cooling and (wet_bulb is None or wet_bulb > dry_bulb):
            raise ValueError(f"Invalid coincident cooling WB in {station['id']}")
        conditions.append({
            "id": f"{kind}-{pct:g}",
            "name": f"Cooling {pct:g}% DB / coincident WB" if cooling else f"Heating {pct:g}% DB",
            "kind": kind,
            "annual_percentile": pct,
            "annual_exceedance_percent": pct,
            "frequency_basis": "Percentage of annual hours when dry-bulb temperature is equaled or exceeded.",
            "dry_bulb_c": dry_bulb,
            "wet_bulb_c": wet_bulb,
            "humidity_type": "Wetbulb" if cooling else None,
            "humidity_note": "Mean coincident wet-bulb at the cooling dry-bulb design condition." if cooling else "No coincident humidity is supplied for this heating dry-bulb condition.",
            "source_name": obj[1],
            "design_pressure_pa": float(obj[15]),
        })
    required = {"cooling-0.4", "cooling-1", "cooling-2", "heating-99.6", "heating-99"}
    if {c["id"] for c in conditions} != required:
        raise ValueError(f"Unexpected design-condition coverage: {station['id']}")
    conditions.sort(key=lambda c: (c["kind"] != "cooling", c["annual_percentile"]))
    return {
        "id": station["id"], "name": station["name"],
        "country": station["country"], "region": station["region"],
        "station_name": site[1].removesuffix(" Design_Conditions"),
        "latitude": latitude, "longitude": longitude,
        "elevation_m": elevation, "timezone_utc_offset": timezone,
        "pressure_pa": round(101325 * (1 - 2.25577e-5 * elevation) ** 5.2559, 3),
        "pressure_basis": "Standard atmosphere at station elevation, not a weather observation.",
        "source_label": f"EnergyPlus / {dataset}",
        "conditions": conditions,
        "source": {
            "url": station["url"],
            "sha256": hashlib.sha256(raw).hexdigest(),
            "dataset": dataset,
            "design_handbook_year": 2009,
            "weather_file": station["weather_file"],
            "period": None,
            "note": "Historical 2009 handbook design conditions distributed by EnergyPlus. Observation period is not specified in the DDY. These are not current weather or the latest ASHRAE design data.",
        },
    }


def make_snapshot(source_dir: Path | None) -> dict:
    stations = json.loads((DATA / "stations.json").read_text())

    def load(station: dict) -> dict:
        if source_dir:
            raw = (source_dir / f"{station['id']}.ddy").read_bytes()
        else:
            request = urllib.request.Request(station["url"], headers={"User-Agent": "PsychroMCP-database-builder/1.0"})
            with urllib.request.urlopen(request, timeout=30) as response:
                raw = response.read(2_000_000)
        return parse_ddy(station, raw)

    with ThreadPoolExecutor(max_workers=6) as pool:
        locations = sorted(pool.map(load, stations), key=lambda row: row["id"])
    return {"schema_version": 1, "dataset_version": VERSION,
            "source_catalog_url": CATALOG_URL, "locations": locations}


def build_database(snapshot: dict, output: Path) -> None:
    """Create deterministic database bytes in sorted insertion order."""
    temporary = output.with_suffix(".tmp.sqlite3")
    temporary.unlink(missing_ok=True)
    connection = sqlite3.connect(temporary)
    try:
        connection.executescript("""
            PRAGMA page_size=4096;
            CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE locations (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                country TEXT NOT NULL,
                region TEXT NOT NULL,
                station_name TEXT NOT NULL,
                latitude REAL NOT NULL CHECK(latitude BETWEEN -90 AND 90),
                longitude REAL NOT NULL CHECK(longitude BETWEEN -180 AND 180),
                elevation_m REAL NOT NULL,
                source_label TEXT NOT NULL,
                record_json TEXT NOT NULL
            );
            CREATE TABLE design_conditions (
                location_id TEXT NOT NULL REFERENCES locations(id),
                id TEXT NOT NULL,
                kind TEXT NOT NULL CHECK(kind IN ('cooling', 'heating')),
                annual_exceedance_percent REAL NOT NULL,
                dry_bulb_c REAL NOT NULL,
                wet_bulb_c REAL,
                record_json TEXT NOT NULL,
                PRIMARY KEY(location_id, id)
            );
            CREATE INDEX locations_name ON locations(name COLLATE NOCASE);
            CREATE INDEX conditions_kind ON design_conditions(kind, annual_exceedance_percent);
        """)
        for key in ("schema_version", "dataset_version", "source_catalog_url"):
            connection.execute("INSERT INTO metadata VALUES (?, ?)", (key, str(snapshot[key])))
        for location in sorted(snapshot["locations"], key=lambda x: x["id"]):
            record = {key: value for key, value in location.items() if key != "conditions"}
            connection.execute("INSERT INTO locations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", (
                location["id"], location["name"], location["country"], location["region"],
                location["station_name"], location["latitude"], location["longitude"],
                location["elevation_m"], location["source_label"],
                json.dumps(record, sort_keys=True, separators=(",", ":")),
            ))
            for condition in location["conditions"]:
                connection.execute("INSERT INTO design_conditions VALUES (?, ?, ?, ?, ?, ?, ?)", (
                    location["id"], condition["id"], condition["kind"],
                    condition["annual_exceedance_percent"], condition["dry_bulb_c"], condition["wet_bulb_c"],
                    json.dumps(condition, sort_keys=True, separators=(",", ":")),
                ))
        connection.commit()
        if connection.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise ValueError("SQLite integrity check failed")
        connection.execute("VACUUM")
    finally:
        connection.close()
    temporary.replace(output)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--refresh-source", action="store_true", help="Download the exact DDY URLs and replace the JSON snapshot.")
    parser.add_argument("--source-dir", type=Path, help="Reparse local <station-id>.ddy files without network access.")
    parser.add_argument("--output", type=Path, default=DATA / "climate.sqlite3")
    args = parser.parse_args()
    snapshot_path = DATA / "locations.json"
    if args.refresh_source or args.source_dir:
        snapshot = make_snapshot(args.source_dir)
        snapshot_path.write_text(json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n")
    else:
        snapshot = json.loads(snapshot_path.read_text())
    build_database(snapshot, args.output)
    print(f"Built {args.output}: {len(snapshot['locations'])} stations, "
          f"{sum(len(r['conditions']) for r in snapshot['locations'])} design conditions.")


if __name__ == "__main__":
    main()

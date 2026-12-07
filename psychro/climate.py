"""Read-only, versioned location design conditions. No runtime network calls."""

from __future__ import annotations

import json
from pathlib import Path
import sqlite3

DATABASE = Path(__file__).resolve().parents[1] / "data" / "climate.sqlite3"
DATASET_VERSION = "energyplus-ddy-2009-v1"


def _connect() -> sqlite3.Connection:
    connection = sqlite3.connect(f"{DATABASE.as_uri()}?mode=ro&immutable=1", uri=True)
    connection.row_factory = sqlite3.Row
    return connection


def search_locations(query: str = "", limit: int = 50) -> list[dict]:
    """Find stations by city, airport, region, country code, or stable ID.

    Results have a stable alphabetical order. Percent and underscore characters
    are treated literally. Values in this database always use SI units.
    """
    if not isinstance(query, str) or len(query) > 120:
        raise ValueError("Location query must be a string of at most 120 characters.")
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
        raise ValueError("Location limit must be an integer from 1 to 100.")
    term = query.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    pattern = f"%{term}%"
    connection = _connect()
    try:
        rows = connection.execute("""
            SELECT id, name, country, region, latitude, longitude, elevation_m, source_label
            FROM locations
            WHERE name LIKE ? ESCAPE '\\' OR id LIKE ? ESCAPE '\\'
               OR region LIKE ? ESCAPE '\\' OR country LIKE ? ESCAPE '\\'
               OR station_name LIKE ? ESCAPE '\\'
            ORDER BY name COLLATE NOCASE, id LIMIT ?
        """, (pattern, pattern, pattern, pattern, pattern, limit)).fetchall()
        return [dict(row) for row in rows]
    finally:
        connection.close()


def get_location(location_id: str) -> dict | None:
    """Return all five design conditions plus exact source metadata for a station.

    Heating conditions intentionally have no wet-bulb value. The source DDY's
    saturated heating-air assumption is not a coincident humidity observation.
    """
    connection = _connect()
    try:
        row = connection.execute("SELECT record_json FROM locations WHERE id = ?", (location_id,)).fetchone()
        if row is None:
            return None
        result = json.loads(row["record_json"])
        conditions = connection.execute("""
            SELECT record_json FROM design_conditions WHERE location_id = ?
            ORDER BY kind, annual_exceedance_percent
        """, (location_id,)).fetchall()
        result["conditions"] = [json.loads(condition["record_json"]) for condition in conditions]
        result["dataset_version"] = DATASET_VERSION
        return result
    finally:
        connection.close()


def database_info() -> dict:
    connection = _connect()
    try:
        info = dict(connection.execute("SELECT key, value FROM metadata"))
        info["location_count"] = connection.execute("SELECT count(*) FROM locations").fetchone()[0]
        info["condition_count"] = connection.execute("SELECT count(*) FROM design_conditions").fetchone()[0]
        info["units"] = {"temperature": "degC", "elevation": "m", "pressure": "Pa"}
        info["note"] = "Historical 2009 design conditions from EnergyPlus DDY files. Not current weather or the latest ASHRAE data."
        return info
    finally:
        connection.close()

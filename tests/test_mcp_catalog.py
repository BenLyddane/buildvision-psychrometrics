"""Check client workflows that pass a discovery result into a second MCP tool."""

import asyncio
import base64
from io import BytesIO

from mcp.server.fastmcp.exceptions import ToolError
from PIL import Image
import pytest

from psychro.mcp_server import mcp


def call(name, **arguments):
    return asyncio.run(mcp.call_tool(name, arguments))


def test_location_search_advertises_the_same_bounds_it_enforces():
    tools = {tool.name: tool for tool in asyncio.run(mcp.list_tools())}
    properties = tools["search_locations"].inputSchema["properties"]
    assert properties["query"]["maxLength"] == 120
    assert (properties["limit"]["minimum"], properties["limit"]["maximum"]) == (1, 100)
    for args in ({"query": "x" * 121}, {"limit": 0}, {"limit": 101}, {"limit": True}):
        with pytest.raises(ToolError):
            call("search_locations", **args)


def test_location_cooling_state_uses_elevation_or_converted_pressure(monkeypatch):
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://example.test")
    stations = call("search_locations", query="Chicago", limit=1)[1]["locations"]
    station = call("get_location_conditions", location_id=stations[0]["id"])[1]
    cooling = next(row for row in station["conditions"] if row["kind"] == "cooling")
    state = {"dry_bulb": cooling["dry_bulb_c"], "wet_bulb": cooling["wet_bulb_c"]}
    by_elevation = call("calculate_state", state=state, elevation=station["elevation_m"], include_image=False)
    by_pressure = call("calculate_state", state=state, pressure=station["pressure_pa"] / 1000, include_image=False)
    assert by_elevation.structuredContent["pressure"] == pytest.approx(by_pressure.structuredContent["pressure"])
    assert by_elevation.structuredContent["states"][0]["humidity_ratio"] == pytest.approx(
        by_pressure.structuredContent["states"][0]["humidity_ratio"])
    with pytest.raises(ToolError, match="kPa"):
        call("calculate_state", state=state, pressure=station["pressure_pa"], include_image=False)


def test_capped_multistep_png_metadata_matches_link_and_embedded_file(monkeypatch):
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://example.test")
    request = {"initial": {"dry_bulb": 22, "relative_humidity": 45},
               "steps": [{"kind": "sensible", "target_dry_bulb": 23 + i} for i in range(11)]}
    args = {"mode": "process", "request": request, "format": "png", "visual": "process", "scale": 3}
    link = call("export_calculation", **args).structuredContent
    embedded = call("export_calculation", **args, include_file=True)
    with Image.open(BytesIO(base64.b64decode(embedded.content[1].data))) as png:
        for metadata in (link, embedded.structuredContent):
            assert png.size == (metadata["width"], metadata["height"])
            assert metadata["url"] == link["url"]

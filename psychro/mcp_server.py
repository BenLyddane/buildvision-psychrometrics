"""Public, read-only MCP tools using the official MCP Python SDK."""

import base64
import json
import os
from typing import Literal

from mcp.server.fastmcp import Context, FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import CallToolResult, ImageContent, TextContent, ToolAnnotations

from psychro.climate import database_info, get_location, search_locations as find_locations
from psychro.engine import CalculationRequest, MixingRequest, ProcessRequest, StateInput
from psychro.service import execute, render_png
from psychro.presets import list_presets, get_preset
from psychro.methodology import METHODOLOGY

INSTRUCTIONS = """BuildVision Psychrometrics provides deterministic calculations using PsychroLib 2.5.0.
Use SI (C, kPa, kg dry air/s) or IP (F, psi, lb dry air/min). Relative humidity is 0-100 percent;
humidity ratio is kg/kg or lb/lb, not g/kg or grains/lb. Provide dry bulb plus exactly one moisture property.
Pressure defaults to 101.325 kPa; provide pressure OR elevation when known. Heat loads require dry-air mass flow.
Search the location database for design conditions before guessing weather. These are historical design data,
not live weather; preserve source and vintage. Heating records have no coincident humidity; ask for it.
Use simulate_process for sensible, cooling-coil, evaporative or isothermal humidification sequences.
Use mix_air for two streams with a dry-air mass fraction. Inspect returned assumptions and units.
Display the returned PNG image and include interactive_chart_url so users can explore the 2D/3D chart.
SVG and PNG URLs are reproducible, self-contained public links. Inputs are encoded in links; no saved user accounts.
Never invent calculation results. All tools are public, read-only and need no authentication."""

mcp = FastMCP(
    "BuildVision Psychrometrics",
    instructions=INSTRUCTIONS,
    json_response=True,
    stateless_http=True,
    max_request_body_size=65536,
    # This service deliberately accepts all public clients/origins. It has no
    # secrets, mutable tools, private network calls, or session credentials.
    transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
)
READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)


def origin(ctx: Context) -> str:
    configured = os.getenv("PUBLIC_BASE_URL") or os.getenv("VERCEL_PROJECT_PRODUCTION_URL")
    if configured:
        return configured if configured.startswith("https://") else "https://" + configured
    request = ctx.request_context.request
    return str(request.base_url).rstrip("/") if request is not None else ""


def tool_result(mode, inputs, ctx, include_image):
    result = execute(mode, inputs, origin(ctx))
    svg = result.pop("chart_svg")
    # Chart geometry remains available in the public chart JSON. Keeping it out
    # of model context makes tool results concise without losing any properties.
    for key in ("chart_grid_si", "chart_points_si", "chart_paths_si"):
        result.pop(key, None)
    content = [TextContent(type="text", text=json.dumps(result, ensure_ascii=False, allow_nan=False))]
    if include_image:
        content.append(ImageContent(type="image", mimeType="image/png", data=base64.b64encode(render_png(svg)).decode()))
    return CallToolResult(content=content, structuredContent=result)


@mcp.tool(name="calculate_state", annotations=READ_ONLY)
def state_tool(state: StateInput, ctx: Context, units: Literal["SI", "IP"] = "SI", pressure: float | None = None, elevation: float | None = None, include_image: bool = True) -> CallToolResult:
    """Solve a moist-air state from dry bulb and one moisture property. Returns all properties, explicit units and a chart."""
    return tool_result("states", CalculationRequest(states=[state], units=units, pressure=pressure, elevation=elevation, title=state.label), ctx, include_image)


@mcp.tool(name="calculate_process", annotations=READ_ONLY)
def process_tool(request: CalculationRequest, ctx: Context, include_image: bool = True) -> CallToolResult:
    """Calculate 1-12 specified states and energy/moisture differences. With dry_air_mass_flow, return signed heat loads and condensate rates. State connections are schematic."""
    return tool_result("states", request, ctx, include_image)


@mcp.tool(name="simulate_process", annotations=READ_ONLY)
def simulate_tool(request: ProcessRequest, ctx: Context, include_image: bool = True) -> CallToolResult:
    """Build a process from an initial state and steps: sensible (target_dry_bulb), cooling_coil (target_dry_bulb + relative_humidity), evaporative (efficiency 0-1), humidification (isothermal delta_humidity_ratio)."""
    return tool_result("process", request, ctx, include_image)


@mcp.tool(name="mix_air", annotations=READ_ONLY)
def mixing_tool(request: MixingRequest, ctx: Context, include_image: bool = True) -> CallToolResult:
    """Mix two air streams by conserved dry-air mass, moisture and enthalpy. fraction_a is the dry-air mass fraction, not volume fraction. Rejects fog/supersaturated mixtures."""
    return tool_result("mixing", request, ctx, include_image)


@mcp.tool(name="search_locations", annotations=READ_ONLY)
def locations_tool(query: str = "", limit: int = 20) -> dict:
    """Find design-weather stations by city, country, region or station name. Includes historical dataset provenance; not a weather forecast."""
    if len(query) > 120 or not 1 <= limit <= 100:
        raise ValueError("Query must be at most 120 characters; limit must be 1-100.")
    return {"locations": find_locations(query, limit), "database": database_info()}


@mcp.tool(name="get_location_conditions", annotations=READ_ONLY)
def location_tool(location_id: str) -> dict:
    """Get a station's design dry bulbs, coincident cooling wet bulbs, elevation and source. Heating dry bulbs have no observed coincident moisture property."""
    location = get_location(location_id)
    if location is None:
        raise ValueError("Unknown location_id. Use search_locations first.")
    return location


@mcp.resource("psychro://methodology")
def methodology() -> str:
    return json.dumps({"instructions": INSTRUCTIONS, **METHODOLOGY}, ensure_ascii=False)


@mcp.tool(name="get_preset", annotations=READ_ONLY)
def preset_tool(name: Literal["cooling", "heating", "dehumidification", "evaporative", "mixing", "humidification"], units: Literal["SI", "IP"] = "SI") -> dict:
    """Return explicit example inputs for six common scenarios. Call simulate_process or mix_air with the returned request to calculate and render. Defaults are illustrative, not project design criteria."""
    return get_preset(name, units)


@mcp.resource("psychro://presets")
def preset_resource() -> str:
    return json.dumps(list_presets())


@mcp.resource("psychro://climate-database")
def climate_metadata() -> str:
    return json.dumps(database_info(), sort_keys=True)


@mcp.prompt()
def analyze_air_process(description: str) -> str:
    return f"Use BuildVision Psychrometrics tools for this process: {description}. Ask for missing state or flow information. Use sourced location design data when relevant, preserve units and assumptions, show the chart image and interactive link, and never estimate tool outputs."


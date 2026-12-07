"""Public, read-only MCP tools using the official MCP Python SDK."""

import base64
import json
import os
from typing import Annotated, Any, Literal
from xml.etree import ElementTree

from mcp.server.fastmcp import Context, FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import (
    BlobResourceContents,
    CallToolResult,
    EmbeddedResource,
    ImageContent,
    TextContent,
    TextResourceContents,
    ToolAnnotations,
)
from pydantic import Field

from psychro.climate import database_info, get_location, search_locations as find_locations
from psychro.engine import CalculationRequest, ChartOptions, MixingRequest, ProcessRequest, StateInput
from psychro.service import MODELS, Mode, execute, render_png
from psychro.exports import render_report, render_slides
from psychro.presets import list_presets as available_presets, get_preset
from psychro.methodology import DEFINITIONS, EQUATIONS, METHODOLOGY

INSTRUCTIONS = """BuildVision Psychrometrics provides deterministic calculations using PsychroLib 2.5.0.
Tools default to SI, even though the website starts in Fahrenheit. Explicitly select units='IP' for Fahrenheit.
Use SI (C, kPa, meters, kg dry air/s) or IP (F, psi, feet, lb dry air/min). Relative humidity is 0-100 percent;
humidity ratio is kg/kg or lb/lb, not g/kg or grains/lb. Provide dry bulb plus exactly one moisture property.
Pressure is absolute and defaults to 101.325 kPa (14.696 psi); provide pressure OR elevation when known.
Heat loads require dry-air mass flow, not volumetric flow. IP enthalpy preserves the SI zero reference.
Search the location database for design conditions before guessing weather. These are historical design data,
not live weather; preserve source and vintage. Location conditions and preset descriptions identify their units;
convert location values before using them in an IP request. Heating records have no coincident humidity; ask for it.
Use calculate_state for a single point or calculate_process for a list of explicitly specified states.
Use simulate_process for sensible, cooling-coil, evaporative or isothermal humidification sequences.
Use mix_air for two streams with a dry-air mass fraction. Inspect returned assumptions and units.
Use list_presets then get_preset for explicit example inputs in either unit system. Replace examples with project inputs.
Use explain_parameter for chart reading help and get_equations for the equations, conventions and sources.
The chart uses dry-bulb temperature and humidity ratio as linear coordinates at the specified pressure.
Optional chart_options.layers selects rh, enthalpy, wetbulb, volume, density, dewpoint and grid guides.
Display the returned PNG image and include interactive_chart_url so users can explore the psychrometric chart.
Use export_calculation for SVG, high-resolution PNG (scale=3), PDF reports, PowerPoint slides, JSON or interactive links.
Exports use the same validated inputs and chart options as calculations, with the BV logo on charts, reports and slides.
Export links are returned by default; request include_file=true only when the actual file content is needed.
Chart and export URLs are reproducible, self-contained public links. Inputs are encoded in links; no saved user accounts.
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
def state_tool(state: StateInput, ctx: Context, units: Literal["SI", "IP"] = "SI", pressure: float | None = None, elevation: float | None = None, include_image: bool = True, chart_options: ChartOptions | None = None) -> CallToolResult:
    """Solve a moist-air state from dry bulb and one moisture property. Returns all properties, explicit units and a chart."""
    return tool_result("states", CalculationRequest(states=[state], units=units, pressure=pressure, elevation=elevation, title=state.label, chart_options=chart_options), ctx, include_image)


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
def locations_tool(query: str = "", limit: int = 20) -> dict[str, Any]:
    """Find design-weather stations by city, country, region or station name. Includes historical dataset provenance; not a weather forecast."""
    if len(query) > 120 or not 1 <= limit <= 100:
        raise ValueError("Query must be at most 120 characters; limit must be 1-100.")
    return {"locations": find_locations(query, limit), "database": database_info()}


@mcp.tool(name="get_location_conditions", annotations=READ_ONLY)
def location_tool(location_id: str) -> dict[str, Any]:
    """Get a station's design dry bulbs, coincident cooling wet bulbs, elevation and source. Heating dry bulbs have no observed coincident moisture property."""
    location = get_location(location_id)
    if location is None:
        raise ValueError("Unknown location_id. Use search_locations first.")
    return location


@mcp.resource("psychro://methodology")
def methodology() -> str:
    return json.dumps({"instructions": INSTRUCTIONS, **METHODOLOGY}, ensure_ascii=False)


@mcp.tool(name="get_preset", annotations=READ_ONLY)
def preset_tool(name: Literal["cooling", "heating", "dehumidification", "evaporative", "mixing", "humidification"], units: Literal["SI", "IP"] = "SI") -> dict[str, Any]:
    """Return explicit example inputs for six common scenarios. Call simulate_process or mix_air with the returned request to calculate and render. Defaults are illustrative, not project design criteria."""
    return get_preset(name, units)


@mcp.tool(name="list_presets", annotations=READ_ONLY)
def presets_tool() -> dict[str, Any]:
    """List available scenario IDs and process modes. Use get_preset(id, units='IP' or 'SI') for editable inputs, then calculate them. Descriptions use SI; example inputs are not project design criteria."""
    return {"presets": available_presets(), "units": ["SI", "IP"], "default_units": "SI"}


Parameter = Literal[
    "dry_bulb", "wet_bulb", "dew_point", "relative_humidity", "humidity_ratio",
    "enthalpy", "specific_volume", "density", "pressure", "mass_flow", "saturation",
    "process", "total_load", "sensible_load", "latent_load", "water_rate",
]


@mcp.tool(name="explain_parameter", annotations=READ_ONLY)
def parameter_tool(name: Parameter) -> dict[str, Any]:
    """Explain a chart parameter, symbol, units, how to read it, and its calculation equation. Includes assumptions and PsychroLib sources. Use mass_flow for dry_air_mass_flow and water_rate for condensate or water addition."""
    definition = DEFINITIONS[name]
    equation = next(item for item in EQUATIONS if item["id"] == definition["equation"])
    return {"parameter": name, **definition, "equation_details": equation, "sources": METHODOLOGY["sources"]}


@mcp.tool(name="get_equations", annotations=READ_ONLY)
def equations_tool(query: Annotated[str, Field(max_length=120)] = "", equation_id: Annotated[str | None, Field(max_length=80)] = None, category: Annotated[str | None, Field(max_length=80)] = None) -> dict[str, Any]:
    """Return the documented equations, process balances, unit conversions and sources. With no filters, return every equation and a catalog of IDs and categories. Filter by exact equation_id, exact category, or free-text query; combined filters intersect. Underscores in IDs are accepted as hyphens. Equations use SI unless labeled otherwise."""
    term = query.strip().casefold().replace("_", "-")
    identifier = equation_id.strip().casefold().replace("_", "-") if equation_id is not None else None
    group = category.strip().casefold() if category is not None else None
    equations = [item for item in EQUATIONS
                 if (identifier is None or item["id"] == identifier)
                 and (group is None or item["group"].casefold() == group)
                 and (not term or term in json.dumps(item, ensure_ascii=False).casefold().replace("_", "-"))]
    return {"equations": equations, "catalog": [{"id": item["id"], "title": item["title"], "category": item["group"]} for item in EQUATIONS],
            "categories": list(dict.fromkeys(item["group"] for item in EQUATIONS)),
            "version": METHODOLOGY["version"], "basis": METHODOLOGY["basis"], "sources": METHODOLOGY["sources"]}


ExportFormat = Literal["svg", "png", "pdf", "pptx", "json", "interactive"]
EXPORT_MIME_TYPES = {
    "svg": "image/svg+xml",
    "png": "image/png",
    "pdf": "application/pdf",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "json": "application/json",
    "interactive": "text/html",
}


@mcp.tool(name="export_calculation", annotations=READ_ONLY)
def export_tool(
    mode: Mode,
    request: dict,
    ctx: Context,
    format: ExportFormat = "png",
    scale: Annotated[int, Field(ge=1, le=3, strict=True)] = 3,
    include_file: bool = False,
    chart_options: ChartOptions | None = None,
) -> CallToolResult:
    """Export a calculation as a branded SVG, PNG, PDF report, PowerPoint slides, full JSON, or interactive chart link.

    mode='states': request uses calculate_process's CalculationRequest (states contains 1-12 points).
    mode='process': request uses simulate_process's ProcessRequest (initial plus steps).
    mode='mixing': request uses mix_air's MixingRequest (stream_a, stream_b, fraction_a).
    All requests accept units='SI' (default) or 'IP', pressure OR elevation, title, dry_air_mass_flow,
    and chart_options. Optional top-level chart_options overrides the request's chart options, including
    layers and show_logo. Request fields are validated against the same models as calculation tools.
    scale=1-3 applies only to PNG; 3 gives the highest resolution. SVG is resolution-independent.
    Returns a shareable download URL and metadata. include_file=true also embeds actual export content
    (PNG image or file resource); omit it to keep model context small. Interactive charts use URLs only.
    """
    if format == "interactive" and include_file:
        raise ValueError("Interactive charts are shared by URL. Use include_file=false, or select a file format.")
    inputs = MODELS[mode].model_validate(request)
    if chart_options is not None:
        inputs = inputs.model_copy(update={"chart_options": chart_options})
    result = execute(mode, inputs, origin(ctx))
    svg = result["chart_svg"]
    chart_url = result["interactive_chart_url"]
    url = chart_url if format == "interactive" else f"{chart_url}.{format}"
    if format == "png":
        url += f"?scale={scale}"
    metadata = {
        "format": format,
        "mime_type": EXPORT_MIME_TYPES[format],
        "url": url,
        "interactive_chart_url": chart_url,
        "calculation_id": result["calculation_id"],
        "service_version": result["service_version"],
        "units": inputs.units,
        "inputs": inputs.model_dump(exclude_none=True),
    }
    if format in ("png", "svg"):
        root = ElementTree.fromstring(svg)
        multiplier = scale if format == "png" else 1
        metadata.update(width=round(float(root.attrib["width"]) * multiplier),
                        height=round(float(root.attrib["height"]) * multiplier))
    file_content = None
    if include_file:
        uri = url if url.startswith(("https://", "http://")) else f"psychro://calculation/{result['calculation_id']}/{format}"
        if format in ("svg", "json"):
            value = svg if format == "svg" else json.dumps(result, ensure_ascii=False, allow_nan=False)
            metadata["byte_size"] = len(value.encode())
            file_content = EmbeddedResource(type="resource", resource=TextResourceContents(uri=uri, mimeType=EXPORT_MIME_TYPES[format], text=value))
        else:
            data = render_png(svg, scale) if format == "png" else render_report(result) if format == "pdf" else render_slides(result)
            metadata["byte_size"] = len(data)
            encoded = base64.b64encode(data).decode()
            file_content = ImageContent(type="image", mimeType="image/png", data=encoded) if format == "png" else EmbeddedResource(
                type="resource", resource=BlobResourceContents(uri=uri, mimeType=EXPORT_MIME_TYPES[format], blob=encoded))
    content = [TextContent(type="text", text=json.dumps(metadata, ensure_ascii=False, allow_nan=False))]
    if file_content is not None:
        content.append(file_content)
    return CallToolResult(content=content, structuredContent=metadata)


@mcp.resource("psychro://presets")
def preset_resource() -> str:
    return json.dumps(available_presets())


@mcp.resource("psychro://climate-database")
def climate_metadata() -> str:
    return json.dumps(database_info(), sort_keys=True)


@mcp.prompt()
def analyze_air_process(description: str) -> str:
    return f"Use BuildVision Psychrometrics tools for this process: {description}. Ask for missing state or flow information. Use sourced location design data when relevant, preserve units and assumptions, show the chart image and interactive link, and never estimate tool outputs."


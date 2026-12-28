"""Public, read-only MCP tools using the official MCP Python SDK."""

import base64
import hashlib
import json
import os
from typing import Annotated, Any, Literal
from xml.etree import ElementTree

from mcp.server.fastmcp import Context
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
from psychro.equation_calculators import (
    CALCULATORS as EQUATION_CALCULATORS,
    EquationCalculationRequest,
    EquationInputConversionRequest,
    calculate_equation as evaluate_equation,
    convert_equation_inputs as convert_inputs,
)
from psychro.service import MODELS, Mode, execute, png_geometry, render_png
from psychro.exports import render_report, render_slides
from psychro.presets import list_presets as available_presets, get_preset
from psychro.methodology import DEFINITIONS, EQUATIONS, METHODOLOGY
from psychro.usage import UsageFastMCP

INSTRUCTIONS = """BuildVision Psychrometrics provides deterministic calculations using PsychroLib 2.5.0.
State, process and mixing requests default to SI, even though the website starts in Fahrenheit.
Explicitly select units='IP' in those requests for Fahrenheit.
Use SI (C, kPa, meters, kg dry air/s) or IP (F, psi, feet, lb dry air/min). Relative humidity is 0-100 percent;
humidity ratio is kg/kg or lb/lb, not g/kg or grains/lb. Provide exactly two independent properties: dry_bulb, wet_bulb, dew_point, relative_humidity, humidity_ratio, enthalpy, specific_volume, or density. Dew point and humidity ratio cannot be paired. Ambiguous or impossible pairs are rejected.
Pressure is absolute and defaults to 101.325 kPa (14.696 psi); provide pressure OR elevation when known.
Heat loads require dry-air mass flow, not volumetric flow. IP enthalpy preserves the SI zero reference.
Use search_locations and pass the station id to get_location_conditions as location_id.
These are historical design conditions. Preserve the source and vintage and never present them as live weather.
For SI cooling calculations use dry_bulb_c as dry_bulb, wet_bulb_c as wet_bulb and elevation_m as elevation.
For IP convert temperatures to Fahrenheit and elevation to feet. Heating records require a separate moisture input.
If supplying pressure instead of elevation, divide pressure_pa or design_pressure_pa by 1000 for SI (kPa)
or by 6894.757293168 for IP (psi). Never pass pascals directly to state, process or mixing tools.
Use calculate_state for a single point or calculate_process for a list of explicitly specified states.
For calculate_state pass state and units alongside each other. For calculate_process, simulate_process and mix_air,
put all calculation fields, including units, inside request. Pass include_image at the top level in either case.
Use simulate_process for sensible, cooling-coil, evaporative, isothermal humidification or recovery-wheel sequences.
Wheel steps accept wheel_type='dry' or 'enthalpy', exhaust with two independent properties, sensible_effectiveness,
and exhaust_flow_ratio on a dry-air mass basis (default 1). Enthalpy wheels accept either separate
sensible_effectiveness and latent_effectiveness, or total_effectiveness alone. Never combine the two input modes.
Effectiveness values are fractions from 0 to 1. Wheel exhaust inlet/outlet states and signed transfers are in segments[].wheel.
Total effectiveness uses minimum dry-air mass flow and inlet enthalpy difference. Total mode assumes moisture
effectiveness equals total effectiveness to estimate both outlet states; it is not independent latent performance.
Use mix_air for two streams with a dry-air mass fraction. Inspect returned assumptions and units.
Use list_presets then get_preset for explicit example inputs in either unit system. Replace examples with project inputs.
Use explain_parameter for chart reading help. Filter get_equations by equation_id or query to keep responses small.
Use calculate_equation for the executable calculators listed by get_equations. Supply exactly the documented input
keys. Each field lists its native unit and allowed units. Optional input_units maps field keys to supplied units;
omitted units use that field's native unit. Mixed units within one request are supported. Temperature differences
convert without an absolute-temperature offset. The formula and result units remain explicitly declared.
Use convert_equation_inputs to change field units while preserving the physical values and to retrieve converted bounds.
Show returned units, substitution and assumptions. Preserve method and approximate flags: fixed-coefficient HVAC
shortcuts such as 1.085 × CFM × delta-T are approximations, not full psychrometric state calculations.
The chart uses dry-bulb temperature and humidity ratio as linear coordinates at the specified pressure.
Optional chart_options.layers selects rh, enthalpy, wetbulb, volume, density, dewpoint and grid guides.
Set chart_options.show_logo=false to hide the logo on the chart; report and slide headers retain BuildVision branding.
Display the returned PNG image and include interactive_chart_url so users can explore the psychrometric chart.
Process tools also return an equipment diagram PNG, structured process_diagrams and process diagram download URLs.
Show the process diagram to explain the air streams and equations. include_image=false omits all image content.
Use export_calculation for SVG, high-resolution PNG (scale=3), PDF reports, PowerPoint slides, JSON or interactive links.
Set visual='process' with SVG or PNG to export equipment diagrams. PDF and PPTX always include them when applicable.
Use export_equation for SVG or PNG diagrams from a process equation calculator.
Exports use the same validated inputs and chart options as calculations, with the BV logo shown by default.
For export_calculation use the returned inputs as request. Links are returned by default. Set include_file=true
only for the actual file content. export_equation always returns the diagram itself.
Chart and export URLs are reproducible, self-contained public links. Inputs are encoded in links; no saved user accounts.
Failed calls may log numeric calculation inputs and options for debugging. Avoid sensitive inputs. See https://buildvisionpsychrometrics.com/privacy
Never invent calculation results. All tools are public, read-only and need no authentication."""

mcp = UsageFastMCP(
    "BuildVision Psychrometrics",
    instructions=INSTRUCTIONS,
    json_response=True,
    stateless_http=True,
    max_request_body_size=65536,
    # Calculation tools accept public clients without session credentials.
    # Server-side usage credentials are never exposed to tool callers.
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
    process_svg = result.get("process_diagram_svg")
    # Chart geometry remains available in the public chart JSON. Keeping it out
    # of model context makes tool results concise without losing any properties.
    for key in ("chart_grid_si", "chart_points_si", "chart_paths_si"):
        result.pop(key, None)
    result = _compact_visuals(result)
    content = [TextContent(type="text", text=json.dumps(result, ensure_ascii=False, allow_nan=False))]
    if include_image:
        if process_svg:
            content.append(ImageContent(type="image", mimeType="image/png", data=base64.b64encode(render_png(process_svg)).decode()))
        content.append(ImageContent(type="image", mimeType="image/png", data=base64.b64encode(render_png(svg)).decode()))
    return CallToolResult(content=content, structuredContent=result)


def _compact_visuals(result):
    """Keep equations and stream values in context without duplicating SVG markup."""
    compact = {key: value for key, value in result.items()
               if key not in {"process_diagram_svg", "psychrometric_chart_svg", "psychrometric_chart_result"}}
    if "process_diagrams" in compact:
        compact["process_diagrams"] = [{key: value for key, value in diagram.items() if key != "svg"}
                                       for diagram in compact["process_diagrams"]]
    return compact


@mcp.tool(name="calculate_state", annotations=READ_ONLY)
def state_tool(state: StateInput, ctx: Context, units: Literal["SI", "IP"] = "SI", pressure: float | None = None, elevation: float | None = None, include_image: bool = True, chart_options: ChartOptions | None = None) -> CallToolResult:
    """Solve one point. Pass exactly two independent properties in state, e.g. {"state":{"dry_bulb":75,"relative_humidity":50},"units":"IP"}. RH is percent. SI uses °C and kPa, IP uses °F and psi. Supply pressure or elevation, never both."""
    return tool_result("states", CalculationRequest(states=[state], units=units, pressure=pressure, elevation=elevation, title=state.label, chart_options=chart_options), ctx, include_image)


@mcp.tool(name="calculate_process", annotations=READ_ONLY)
def process_tool(request: CalculationRequest, ctx: Context, include_image: bool = True) -> CallToolResult:
    """Calculate 1-12 specified states and energy/moisture differences. Pass {"request":{"units":"SI","states":[{"dry_bulb":25,"relative_humidity":50},{"dry_bulb":30,"relative_humidity":40}]}}. Give two properties per state. Include dry_air_mass_flow in request for loads. For modeled steps use simulate_process."""
    return tool_result("states", request, ctx, include_image)


@mcp.tool(name="simulate_process", annotations=READ_ONLY)
def simulate_tool(request: ProcessRequest, ctx: Context, include_image: bool = True) -> CallToolResult:
    """Model steps. Example {"request":{"units":"SI","initial":{"dry_bulb":25,"relative_humidity":50},"steps":[{"kind":"sensible","target_dry_bulb":30}]}}. Other kinds are cooling_coil (target_dry_bulb + relative_humidity), evaporative (efficiency 0-1), humidification (isothermal delta_humidity_ratio), wheel (wheel_type dry/enthalpy, exhaust air state, exhaust_flow_ratio, dry uses sensible_effectiveness, enthalpy uses separate sensible_effectiveness + latent_effectiveness or total_effectiveness alone). Total mode assumes moisture effectiveness equals total effectiveness to estimate both outlet states. Wheel effectiveness is 0-1, ratio uses dry-air mass, and both exhaust states and conserved transfers are returned in segments[].wheel."""
    return tool_result("process", request, ctx, include_image)


@mcp.tool(name="mix_air", annotations=READ_ONLY)
def mixing_tool(request: MixingRequest, ctx: Context, include_image: bool = True) -> CallToolResult:
    """Mix two air streams by conserved dry-air mass, moisture and enthalpy. fraction_a is the dry-air mass fraction, not volume fraction. Rejects fog/supersaturated mixtures."""
    return tool_result("mixing", request, ctx, include_image)


@mcp.tool(name="search_locations", annotations=READ_ONLY)
def locations_tool(query: Annotated[str, Field(max_length=120)] = "",
                   limit: Annotated[int, Field(ge=1, le=100, strict=True)] = 20) -> dict[str, Any]:
    """Find historical design stations by city, country code, region or station name. Pass the returned id as location_id to get_location_conditions. These data are not forecasts."""
    return {"locations": find_locations(query, limit), "database": database_info()}


@mcp.tool(name="get_location_conditions", annotations=READ_ONLY)
def location_tool(location_id: str) -> dict[str, Any]:
    """Get historical design conditions for a station id from search_locations.

    For SI cooling calculations set state.dry_bulb from dry_bulb_c, state.wet_bulb from wet_bulb_c and
    elevation from elevation_m. Heating conditions require another moisture input. For IP convert to °F and ft.
    If using pressure instead of elevation, convert the station or design pressure from Pa to kPa (SI)
    or psi (IP) before calling a state, process or mixing tool.
    """
    location = get_location(location_id)
    if location is None:
        raise ValueError("Unknown location_id. Use search_locations first.")
    return location


@mcp.resource("psychro://methodology", mime_type="application/json")
def methodology() -> str:
    return json.dumps({"instructions": INSTRUCTIONS, **METHODOLOGY}, ensure_ascii=False)


@mcp.tool(name="get_preset", annotations=READ_ONLY)
def preset_tool(name: Literal["cooling", "heating", "dehumidification", "evaporative", "mixing", "humidification", "dry_wheel", "enthalpy_wheel"], units: Literal["SI", "IP"] = "SI") -> dict[str, Any]:
    """Return explicit example inputs for common scenarios, including dry and enthalpy recovery wheels. Call simulate_process or mix_air with the returned request to calculate and render. Defaults are illustrative, not project design criteria."""
    return get_preset(name, units)


@mcp.tool(name="list_presets", annotations=READ_ONLY)
def presets_tool() -> dict[str, Any]:
    """List available scenario IDs and process modes. Pass the ID as name, e.g. get_preset(name='cooling', units='IP'). Descriptions use SI and example inputs are illustrative."""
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
    """Return equations, process balances, unit conversions and sources. With no filters, return every equation and a catalog of IDs and categories. Equation records include their executable calculators, input keys, native unit, allowed units, defaults and bounds. Pass optional per-field input_units to calculate_equation for mixed-unit inputs. Filter by exact equation_id, exact category, or free-text query; combined filters intersect. Underscores in IDs are accepted as hyphens. Equations use SI unless labeled otherwise."""
    term = query.strip().casefold().replace("_", "-")
    identifier = equation_id.strip().casefold().replace("_", "-") if equation_id is not None else None
    group = category.strip().casefold() if category is not None else None
    equations = [item for item in EQUATIONS
                 if (identifier is None or item["id"] == identifier)
                 and (group is None or item["group"].casefold() == group)
                 and (not term or term in json.dumps(item, ensure_ascii=False).casefold().replace("_", "-"))]
    return {"equations": equations, "catalog": [{"id": item["id"], "title": item["title"], "category": item["group"],
                                                 "calculator_ids": [calculator["id"] for calculator in item.get("calculators", [])]} for item in EQUATIONS],
            "categories": list(dict.fromkeys(item["group"] for item in EQUATIONS)),
            "version": METHODOLOGY["version"], "basis": METHODOLOGY["basis"], "sources": METHODOLOGY["sources"]}


@mcp.tool(name="calculate_equation", annotations=READ_ONLY)
def equation_calculation_tool(request: EquationCalculationRequest, include_image: bool = True) -> CallToolResult:
    """Run an executable equation calculator from get_equations using its calculator_id and exact numeric input keys.

    Each input field declares its native unit and allowed units. Optional request.input_units maps input keys to
    supplied units, independently per field; omitted keys use native units. For example, one request may combine
    Fahrenheit temperature, Pa pressure and g/kg humidity ratio when those choices are listed by the calculator.
    Temperature differences convert without a temperature offset. Optional request.output_units maps result keys
    to selected output units. Results list allowed units, conversion metadata and their native values and units.
    For calculators with state_groups, select exactly two independent properties per group using each property's
    key from the catalog. Dry bulb is optional. For calculators with solve_for_options, request.solve_for selects
    the unknown variable; supply that option's listed inputs. Omit solve_for to retain the default calculation.
    Wheel calculators accept wheel_points with supply and exhaust set independently to 'inlet' or 'outlet'.
    Enter each stream's actual airflow at its selected known station. The other two stations are calculated.
    Enthalpy wheels accept total_effectiveness alone or separate sensible_effectiveness and latent_effectiveness.
    Total mode assumes the same effectiveness for moisture transfer; it is a one-value estimate.
    Input values must be finite numbers; unknown/missing inputs, incompatible units and invalid states are rejected.
    Returns results with units, original and normalized inputs, formula, substitution, assumptions and sources.
    Preserve those flags: standard-air HVAC shortcuts (1.085 × CFM × delta-T, 4.5 × CFM × delta-h, and
    0.68 × CFM × delta-grains/lb) are approximations. Actual-state CFM loads use the supplied inlet conditions.
    Process calculators include physical equipment diagrams, stream properties and substituted equations.
    A diagram PNG is returned by default when available; include_image=false returns text and structured data only.
    Use export_equation for SVG or high-resolution PNG diagrams. For process charts and reports, use
    the state/process/mixing tools and export_calculation.
    """
    evaluated = evaluate_equation(request)
    result = _compact_visuals(evaluated)
    content = [TextContent(type="text", text=json.dumps(result, ensure_ascii=False, allow_nan=False))]
    if include_image and evaluated.get("process_diagram_svg"):
        content.append(ImageContent(type="image", mimeType="image/png",
                                    data=base64.b64encode(render_png(evaluated["process_diagram_svg"])).decode()))
    return CallToolResult(content=content, structuredContent=result)


@mcp.tool(name="convert_equation_inputs", annotations=READ_ONLY)
def equation_input_conversion_tool(request: EquationInputConversionRequest) -> dict[str, Any]:
    """Convert calculator input values and bounds between supported units without changing their physical meaning.

    Discover calculator_id, exact input keys and allowed units with get_equations. Supply all input values and
    optional input_units for their current units; omitted source units use each field's native unit. target_units
    selects new units per field. Omitted target keys retain their current unit. Mixed units are supported.
    Selected state property keys and solve_for use the same schema as calculate_equation.
    Returns converted inputs, their unit map, normalized native values, and per-field min/max bounds in target units.
    Temperature differences use scale only, not the absolute-temperature offset. This validates input ranges but
    does not solve or validate a thermodynamic state; pass the converted values and units to calculate_equation.
    """
    return convert_inputs(**request.model_dump())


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
    visual: Literal["chart", "process"] = "chart",
) -> CallToolResult:
    """Export calculation charts, result tables, diagrams or JSON data.

    SVG/PNG: psychrometric chart, or equipment diagrams with visual='process'.
    PDF: chart, process diagrams, state/load tables, calculation conditions and references.
    PPTX: chart, process diagrams and editable state/load/conditions tables; references in slide notes.
    JSON: complete calculation results, inputs, units, metadata and chart data.
    Interactive: link to the chart and results.

    mode='states': request uses calculate_process's CalculationRequest (states contains 1-12 points).
    mode='process': request uses simulate_process's ProcessRequest (initial plus steps).
    mode='mixing': request uses mix_air's MixingRequest (stream_a, stream_b, fraction_a).
    All requests accept units='SI' (default) or 'IP', pressure OR elevation, title, dry_air_mass_flow,
    and chart_options. Optional top-level chart_options overrides the request's chart options, including
    layers and show_logo. Request fields are validated against the same models as calculation tools.
    scale=1-3 applies only to PNG; 3 gives the highest resolution. SVG is resolution-independent.
    Returns a shareable download URL and metadata. include_file=true also embeds actual export content
    (PNG image or file resource); omit it to keep model context small. Interactive charts use URLs only.
    visual='process' exports physical equipment diagrams with calculated inlet/outlet conditions and equations,
    and is supported for SVG/PNG. A process with at least two states or a mixing calculation is required.
    PDF/PPTX always include both the chart and process diagrams when applicable.
    """
    if format == "interactive" and include_file:
        raise ValueError("Interactive charts are shared by URL. Use include_file=false, or select a file format.")
    if visual == "process" and format not in ("svg", "png"):
        raise ValueError("visual='process' supports SVG and PNG. PDF and PPTX already include process diagrams.")
    inputs = MODELS[mode].model_validate(request)
    if chart_options is not None:
        inputs = inputs.model_copy(update={"chart_options": chart_options})
    result = execute(mode, inputs, origin(ctx))
    svg = result.get("process_diagram_svg") if visual == "process" else result["chart_svg"]
    if not svg:
        raise ValueError("This calculation has no process diagram. Supply a process or mixing calculation.")
    chart_url = result["interactive_chart_url"]
    url = chart_url if format == "interactive" else f"{chart_url}{'.process' if visual == 'process' else ''}.{format}"
    if format == "png":
        url += f"?scale={scale}"
    metadata = {
        "format": format,
        "visual": visual,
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
        width, height = png_geometry(svg, scale)[1:] if format == "png" else (round(float(root.attrib["width"])), round(float(root.attrib["height"])))
        metadata.update(width=width, height=height)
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


@mcp.tool(name="export_equation", annotations=READ_ONLY)
def export_equation_tool(
    request: EquationCalculationRequest,
    format: Literal["svg", "png"] = "png",
    scale: Annotated[int, Field(ge=1, le=3, strict=True)] = 3,
) -> CallToolResult:
    """Export a process equation calculator's physical equipment diagram as SVG or high-resolution PNG.

    Supply the same request as calculate_equation, including selected input and output units. Supports
    calculators that return process_diagrams, such as recovery wheels, coils, mixing, evaporation and
    humidification. Returns the actual image or SVG file resource together with equations and stream data.
    scale=1-3 controls PNG resolution only. Calculators without a physical process diagram are rejected.
    """
    result = evaluate_equation(request)
    svg = result.get("process_diagram_svg")
    if not svg:
        raise ValueError("This calculator has no physical process diagram. Choose a process equation calculator.")
    digest = hashlib.sha256(svg.encode()).hexdigest()
    root = ElementTree.fromstring(svg)
    width, height = png_geometry(svg, scale)[1:] if format == "png" else (round(float(root.attrib["width"])), round(float(root.attrib["height"])))
    data = render_png(svg, scale) if format == "png" else svg.encode()
    metadata = {
        "calculator_id": result["calculator_id"], "format": format,
        "mime_type": EXPORT_MIME_TYPES[format], "calculation_id": digest,
        "width": width, "height": height, "byte_size": len(data),
        "process_diagrams": _compact_visuals(result)["process_diagrams"],
    }
    content = [TextContent(type="text", text=json.dumps(metadata, ensure_ascii=False, allow_nan=False))]
    if format == "png":
        content.append(ImageContent(type="image", mimeType="image/png", data=base64.b64encode(data).decode()))
    else:
        content.append(EmbeddedResource(type="resource", resource=TextResourceContents(
            uri=f"psychro://equation/{digest}/process.svg", mimeType=EXPORT_MIME_TYPES[format], text=svg)))
    return CallToolResult(content=content, structuredContent=metadata)


@mcp.resource("psychro://presets", mime_type="application/json")
def preset_resource() -> str:
    return json.dumps(available_presets())


@mcp.resource("psychro://climate-database", mime_type="application/json")
def climate_metadata() -> str:
    return json.dumps(database_info(), sort_keys=True)


@mcp.resource("psychro://capabilities", mime_type="application/json")
def capabilities() -> str:
    """Map application tasks to public tools, including units and export options."""
    return json.dumps({
        "name": "BuildVision Psychrometrics",
        "authentication": "none",
        "read_only": True,
        "deterministic": True,
        "tasks": {
            "single_air_state": ["calculate_state"],
            "specified_air_states_and_loads": ["calculate_process"],
            "process_sequence": ["simulate_process"],
            "dry_and_enthalpy_wheels": ["simulate_process", "calculate_equation"],
            "air_mixing": ["mix_air"],
            "scenario_presets": ["list_presets", "get_preset"],
            "historical_design_conditions": ["search_locations", "get_location_conditions"],
            "chart_help": ["explain_parameter"],
            "equations": ["get_equations", "calculate_equation", "convert_equation_inputs"],
            "chart_report_and_slide_exports": ["export_calculation"],
            "physical_process_equations": ["calculate_equation", "simulate_process", "mix_air", "export_equation", "export_calculation"],
        },
        "units": {
            "calculation_default": "SI", "website_default": "IP",
            "SI": {"temperature": "C", "pressure": "kPa absolute", "elevation": "m", "dry_air_mass_flow": "kg/s"},
            "IP": {"temperature": "F", "pressure": "psi absolute", "elevation": "ft", "dry_air_mass_flow": "lb/min"},
            "relative_humidity": "percent, 0-100",
            "humidity_ratio": "kg/kg or lb/lb dry air, not g/kg or grains/lb",
            "enthalpy_reference": "SI zero reference in both unit systems",
            "equation_calculators": "Each field accepts its declared allowed units via input_units; omitted units use the native unit. Mixed units are supported.",
        },
        "equation_calculators": [{key: item[key] for key in ("id", "equation_id", "unit_system", "method", "approximate")}
                                 for item in EQUATION_CALCULATORS],
        "chart_options": ChartOptions.model_json_schema(),
        "exports": {"formats": EXPORT_MIME_TYPES, "default_format": "png", "default_png_scale": 3,
                    "png_scale_range": [1, 3], "include_file_default": False,
                    "visuals": ["chart", "process"], "process_visual_formats": ["svg", "png"],
                    "process_equation_export_tool": "export_equation",
                    "interactive": "URL only", "logo": "Optional chart logo; report and slide headers retain BuildVision branding"},
        "limits": {"specified_states": 12, "process_steps": 11, "request_bytes": 65536},
        "resources": ["psychro://methodology", "psychro://presets", "psychro://climate-database"],
    }, ensure_ascii=False, allow_nan=False)


@mcp.prompt()
def analyze_air_process(description: str) -> str:
    return f"Use BuildVision Psychrometrics tools for this process: {description}. Ask for missing state or flow information. Use sourced location design data when relevant, preserve units and assumptions, show the chart image and interactive link, and never estimate tool outputs."


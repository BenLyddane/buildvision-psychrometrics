"""Vercel entrypoint: deterministic REST, MCP, and public chart views."""

import contextlib
import logging
import os
from pathlib import Path
from typing import Annotated, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
from starlette.routing import Route

from psychro.charts import render_svg
from psychro.climate import database_info, get_location, search_locations
from psychro.engine import CalculationRequest, MixingRequest, ProcessRequest
from psychro.input_errors import InputError
from psychro.exports import render_report, render_slides
from psychro.mcp_server import mcp
from psychro.service import VERSION, decode_chart, execute, render_png
from psychro.presets import list_presets, get_preset
from psychro.response_security import CalculationConcurrencyMiddleware, SecurityHeadersMiddleware
from psychro.security import JSONShapeGuard, MCPTransportGuard
from psychro.methodology import METHODOLOGY
from psychro.usage import configure_recorder, usage_enabled
from psychro.usage_store import UpstashUsageRecorder
from psychro.usage_report import create_usage_report_router
from psychro.usage_delivery import create_usage_delivery_router
from psychro.equation_calculators import (
    EquationCalculationRequest, EquationInputConversionRequest,
    calculate_equation, convert_equation_inputs,
)

ROOT = Path(__file__).resolve().parent
logger = logging.getLogger("buildvision.psychrometrics")


def new_mcp_manager():
    # The SDK permits one run() per manager. Keep the registered tools across
    # restarts but never reuse a task group from another ASGI lifespan.
    return StreamableHTTPSessionManager(
        app=mcp._mcp_server, stateless=mcp.settings.stateless_http,
        json_response=mcp.settings.json_response, security_settings=mcp.settings.transport_security,
        max_request_body_size=mcp.settings.max_request_body_size,
    )


class MCPTransport:
    async def __call__(self, scope, receive, send):
        manager = scope.get("state", {}).get("psychro_mcp")
        if manager is not None:
            return await manager.handle_request(scope, receive, send)
        # Some serverless adapters don't propagate lifespan state. A stateless
        # request can own its own task group without leaking it to the next call.
        manager = new_mcp_manager()
        async with manager.run():
            await manager.handle_request(scope, receive, send)


@contextlib.asynccontextmanager
async def lifespan(app):
    app.state.usage_store = None
    if usage_enabled():
        try:
            app.state.usage_store = UpstashUsageRecorder.from_env()
            configure_recorder(app.state.usage_store)
            if app.state.usage_store is not None:
                await app.state.usage_store.mark_started()
        except Exception:
            logger.warning("Usage storage initialization unavailable; calculations remain available.")
    try:
        manager = new_mcp_manager()
        async with manager.run():
            yield {"psychro_mcp": manager}
    finally:
        configure_recorder(None)
        if app.state.usage_store is not None:
            await app.state.usage_store.aclose()


app = FastAPI(title="BuildVision Psychrometrics", version=VERSION,
              description="Deterministic PsychroLib calculations, process charts and sourced location design conditions. Public, no authentication required.", lifespan=lifespan)
app.add_middleware(JSONShapeGuard)
app.add_middleware(CalculationConcurrencyMiddleware, max_active=8)
app.add_middleware(MCPTransportGuard)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
                   allow_headers=["*"], expose_headers=["Mcp-Session-Id", "MCP-Protocol-Version"], allow_credentials=False)
app.add_middleware(SecurityHeadersMiddleware)
app.include_router(create_usage_report_router(
    lambda: getattr(app.state, "usage_store", None),
    lambda: os.getenv("USAGE_REPORT_SECRET") if usage_enabled() else None,
))
app.include_router(create_usage_delivery_router(
    lambda: getattr(app.state, "usage_store", None),
    lambda: os.getenv("CRON_SECRET") if usage_enabled() else None,
))


@app.exception_handler(ValueError)
async def invalid_value(request, exc):
    content = {"detail": str(exc)}
    if isinstance(exc, InputError):
        content["issues"] = exc.issues
    return JSONResponse(status_code=422, content=content)


@app.exception_handler(RequestValidationError)
async def invalid_request(request, exc):
    errors, issues = [], []
    for error in exc.errors():
        location = list(error["loc"])
        errors.append({"loc": location, "msg": error["msg"], "type": error["type"]})
        path = location[1:] if location and location[0] == "body" else location
        cause = error.get("ctx", {}).get("error")
        if isinstance(cause, InputError):
            issues.extend(cause.prefixed(*path).issues)
        else:
            issues.append({"path": path, "message": error["msg"]})
    return JSONResponse(status_code=422, content={"detail": errors, "issues": issues})


def origin(request):
    value = os.getenv("PUBLIC_BASE_URL") or os.getenv("VERCEL_PROJECT_PRODUCTION_URL")
    if value:
        return value if value.startswith("https://") else "https://" + value
    return str(request.base_url).rstrip("/")


@app.get("/", include_in_schema=False)
def homepage():
    return FileResponse(ROOT / "public" / "index.html")


@app.get("/privacy", include_in_schema=False)
def privacy_policy():
    return FileResponse(ROOT / "public" / "privacy.html")


@app.get("/terms", include_in_schema=False)
def terms_conditions():
    return FileResponse(ROOT / "public" / "terms.html")


@app.get("/api/health")
def health():
    return {"status": "ok", "service": "BuildVision Psychrometrics", "version": VERSION,
            "engine": "PsychroLib 2.5.0", "authentication": "none", "mcp": "/mcp", "database": database_info()}


@app.get("/api/locations")
def locations(q: Annotated[str, Query(max_length=120)] = "", limit: Annotated[int, Query(ge=1, le=100)] = 50):
    return {"locations": search_locations(q, limit), "database": database_info()}


@app.get("/api/presets")
def preset_list():
    return {"presets": list_presets()}


@app.get("/api/methodology")
def methodology():
    return METHODOLOGY


@app.post("/api/equations/calculate")
def equation_calculation(payload: EquationCalculationRequest):
    return calculate_equation(payload)


@app.post("/api/equations/export")
def equation_visual_export(payload: EquationCalculationRequest,
                           format: Literal["svg", "png"] = "svg",
                           scale: Annotated[int, Query(ge=1, le=3)] = 1):
    result = calculate_equation(payload)
    svg = result.get("process_diagram_svg")
    if not svg:
        raise HTTPException(422, "This calculator has no physical process diagram. Choose a process calculator.")
    content = render_png(svg, scale) if format == "png" else svg
    return Response(content, media_type="image/png" if format == "png" else "image/svg+xml",
                    headers={"Content-Disposition": f'attachment; filename="BuildVision-{payload.calculator_id}.{format}"'})


@app.post("/api/equations/convert-inputs")
def equation_input_conversion(payload: EquationInputConversionRequest):
    return convert_equation_inputs(**payload.model_dump())


@app.get("/api/presets/{name}")
def preset(name: str, units: str = "SI"):
    return get_preset(name, units)


@app.get("/api/locations/{location_id}")
def location(location_id: str):
    found = get_location(location_id)
    if found is None:
        raise HTTPException(404, "Location not found. Search /api/locations first.")
    return found


@app.post("/api/calculate")
def calculate(payload: CalculationRequest, request: Request):
    return execute("states", payload, origin(request))


@app.post("/api/simulate")
def simulate(payload: ProcessRequest, request: Request):
    return execute("process", payload, origin(request))


@app.post("/api/mix")
def mix(payload: MixingRequest, request: Request):
    return execute("mixing", payload, origin(request))


@app.post("/api/chart")
def chart(payload: CalculationRequest):
    result = execute("states", payload)
    return Response(result["chart_svg"], media_type="image/svg+xml", headers={"X-Content-Type-Options": "nosniff"})


@app.get("/charts/{token}.process.svg", include_in_schema=False)
def svg_process_diagram(token: str):
    mode, payload = decode_chart(token)
    svg = execute(mode, payload).get("process_diagram_svg")
    if not svg:
        raise HTTPException(422, "A single air state has no process diagram.")
    return Response(svg, media_type="image/svg+xml",
                    headers={"Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff"})


@app.get("/charts/{token}.process.png", include_in_schema=False)
def png_process_diagram(token: str, scale: Annotated[int, Query(ge=1, le=3)] = 1):
    mode, payload = decode_chart(token)
    svg = execute(mode, payload).get("process_diagram_svg")
    if not svg:
        raise HTTPException(422, "A single air state has no process diagram.")
    return Response(render_png(svg, scale), media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


@app.get("/charts/{token}.svg", include_in_schema=False)
def svg_chart(token: str):
    mode, payload = decode_chart(token)
    return Response(execute(mode, payload)["chart_svg"], media_type="image/svg+xml", headers={"Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff"})


@app.get("/charts/{token}.png", include_in_schema=False)
def png_chart(token: str, scale: Annotated[int, Query(ge=1, le=3)] = 1):
    mode, payload = decode_chart(token)
    return Response(render_png(execute(mode, payload)["chart_svg"], scale), media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


@app.get("/charts/{token}.json", include_in_schema=False)
def chart_json(token: str, request: Request):
    mode, payload = decode_chart(token)
    return execute(mode, payload, origin(request))


@app.get("/charts/{token}.pdf", include_in_schema=False)
def pdf_report(token: str, request: Request):
    mode, payload = decode_chart(token)
    return Response(render_report(execute(mode, payload, origin(request))), media_type="application/pdf",
                    headers={"Content-Disposition": 'attachment; filename="BuildVision-Psychrometrics.pdf"'})


@app.get("/charts/{token}.pptx", include_in_schema=False)
def powerpoint_slides(token: str, request: Request):
    mode, payload = decode_chart(token)
    return Response(render_slides(execute(mode, payload, origin(request))),
                    media_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
                    headers={"Content-Disposition": 'attachment; filename="BuildVision-Psychrometrics.pptx"'})


@app.get("/charts/{token}", include_in_schema=False)
def interactive_chart(token: str):
    decode_chart(token)
    return FileResponse(ROOT / "templates" / "chart.html")


@app.get("/llms.txt", include_in_schema=False)
def llms():
    return FileResponse(ROOT / "public" / "llms.txt", media_type="text/plain")


app.router.routes.append(Route(mcp.settings.streamable_http_path, endpoint=MCPTransport()))


@app.get("/{asset:path}", include_in_schema=False)
def static_asset(asset: str):
    # Vercel serves public files from its CDN. This bounded fallback supports local development.
    path = (ROOT / "public" / asset).resolve()
    if (ROOT / "public").resolve() not in path.parents or not path.is_file():
        raise HTTPException(404, "Not found")
    return FileResponse(path)


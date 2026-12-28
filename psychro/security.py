"""Small ASGI guards for the public HTTP service."""

import logging

import anyio
from mcp.server.transport_security import RequestBodyLimitMiddleware
from starlette.datastructures import Headers, MutableHeaders, QueryParams
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send

from psychro.engine import STATE_PROPERTIES
from psychro.json_inputs import DuplicateField, load_inputs
from psychro.mcp_arguments import REQUEST_MODELS, STATE_ALIASES, STATE_OPTIONS


logger = logging.getLogger("buildvision.psychrometrics.transport")
_CALCULATION_PATHS = {
    "/api/calculate", "/api/simulate", "/api/mix", "/api/chart",
    "/api/equations/calculate", "/api/equations/convert-inputs", "/api/equations/export",
}
_MCP_INPUT_KEYS = {
    "request", "state", *STATE_PROPERTIES, *STATE_ALIASES, *STATE_OPTIONS,
    *(key for model in REQUEST_MODELS.values() for key in model.model_fields),
}


def _misplaced_inputs(scope: Scope) -> bool:
    if scope["method"] != "POST" or not scope.get("query_string"):
        return False
    path = scope["path"].rstrip("/")
    params = QueryParams(scope["query_string"])
    if path == "/mcp":
        # MCP clients may attach transport parameters to the endpoint.
        return any(key.lower() in _MCP_INPUT_KEYS for key in params)
    if path not in _CALCULATION_PATHS:
        return False
    allowed = {"format", "scale"} if path == "/api/equations/export" else set()
    return any(key not in allowed or len(params.getlist(key)) != 1 for key in params)


def _misplaced_mcp_fields(body):
    # The SDK otherwise discards these before the tool can validate them.
    if not isinstance(body, dict) or body.get("method") != "tools/call":
        return []
    params = body.get("params")
    return sorted({key.lower() for layer in (body, params) if isinstance(layer, dict)
                   for key in layer if key.lower() in _MCP_INPUT_KEYS})


def _accepts_json(values: list[str]) -> bool:
    """Match JSON against Accept, giving specific ranges precedence over wildcards."""
    ranges = ("application/json", "application/*", "*/*")
    preferences = {}
    for item in ",".join(values or ["*/*"]).lower().split(","):
        media_type, *params = (part.strip() for part in item.split(";"))
        if media_type not in ranges:
            continue
        quality = 1.0
        for param in params:
            name, _, value = param.partition("=")
            if name.strip() == "q":
                try:
                    quality = float(value)
                except ValueError:
                    quality = 0.0
                break
        preferences[media_type] = preferences.get(media_type, False) or 0 < quality <= 1
    return next((preferences[key] for key in ranges if key in preferences), False)


class MCPTransportGuard:
    """Normalize JSON POST requests and disable unused standalone SSE streams.

    The MCP SDK permits GET streams even with stateless JSON responses. This
    service only returns replies to POST requests and never pushes server
    notifications, so retaining an idle stream needlessly occupies a function.
    Streamable HTTP clients must support servers returning 405 for GET.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["path"].rstrip("/") != "/mcp":
            return await self.app(scope, receive, send)
        if scope["method"] in {"GET", "HEAD"}:
            response = Response(status_code=405, headers={"Allow": "POST, OPTIONS"})
            await response(scope, receive, send)
            return
        if scope["method"] == "POST" and scope["path"] in {"/mcp", "/mcp/"}:
            # The static GET fallback otherwise intercepts /mcp/ before a redirect.
            scope = dict(scope, path="/mcp", raw_path=b"/mcp")
            headers = MutableHeaders(scope=scope)
            # The JSON-only SDK checks for a literal prefix. Let it emit its own
            # JSON-RPC 406 when the caller excludes JSON.
            headers["accept"] = "application/json" if _accepts_json(headers.getlist("accept")) else ""
        await self.app(scope, receive, send)


class _BodyReadTimeout(Exception):
    """The bounded request reader exceeded its deadline."""


class JSONShapeGuard:
    """Bound raw bytes with the SDK middleware before inspecting JSON depth.

    Body size alone does not bound nesting: a small, deeply nested document can
    exceed Python's decoder recursion limit and produce a server error. The
    scanner is iterative and ignores brackets inside strings. JSON input must
    use UTF-8, as required for JSON exchanged between open systems.
    """

    def __init__(self, app: ASGIApp, max_body_size: int = 65536, max_depth: int = 32,
                 body_timeout: float = 5.0) -> None:
        self.app = app
        self.max_depth = max_depth
        self.body_timeout = body_timeout
        self.bounded_app = RequestBodyLimitMiddleware(self._validate, max_body_size=max_body_size)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        deadline = anyio.current_time() + self.body_timeout
        body_complete = False

        async def bounded_receive():
            nonlocal body_complete
            if body_complete:
                return await receive()
            try:
                with anyio.fail_after(max(0, deadline - anyio.current_time())):
                    message = await receive()
            except TimeoutError as exc:
                raise _BodyReadTimeout from exc
            if message["type"] != "http.request" or not message.get("more_body", False):
                body_complete = True
            return message

        try:
            await self.bounded_app(scope, bounded_receive, send)
        except _BodyReadTimeout:
            # Only the initial body reader can raise this. Downstream work has
            # not started, and its own computation deadline is independent.
            response = JSONResponse({"detail": "Request body read timed out."}, status_code=408)
            await response(scope, receive, send)

    async def _validate(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        is_mcp = scope["path"].rstrip("/") == "/mcp"
        status = 400 if is_mcp else 422
        if _misplaced_inputs(scope):
            if is_mcp:
                logger.warning("mcp_request_rejected code=misplaced_query")
            response = JSONResponse(
                {"detail": "Unexpected or repeated query parameter. Put calculation inputs and units in the JSON body."},
                status_code=status,
            )
            await response(scope, receive, send)
            return
        content_type = Headers(scope=scope).get("content-type", "").split(";", 1)[0].strip().lower()
        if scope["method"] not in {"POST", "PUT", "PATCH"} or (
                content_type and content_type != "application/json" and not content_type.endswith("+json")):
            await self.app(scope, receive, send)
            return

        # RequestBodyLimitMiddleware consolidates all received body chunks and
        # enforces the cap even without Content-Length or with a false value.
        message = await receive()
        body = message.get("body", b"")
        if message["type"] == "http.request" and body:
            try:
                document = body.decode("utf-8-sig")
                depth = 0
                in_string = False
                escaped = False
                for character in document:
                    if in_string:
                        if escaped:
                            escaped = False
                        elif character == "\\":
                            escaped = True
                        elif character == '"':
                            in_string = False
                    elif character == '"':
                        in_string = True
                    elif character in "[{":
                        depth += 1
                        if depth > self.max_depth:
                            raise ValueError("JSON nesting exceeds the allowed depth")
                    elif character in "]}":
                        depth -= 1
                parsed = load_inputs(document)
            except (UnicodeError, ValueError, RecursionError) as exc:
                if is_mcp:
                    logger.warning("mcp_request_rejected code=%s", "duplicate_field" if isinstance(exc, DuplicateField) else "invalid_json")
                detail = (str(exc) if isinstance(exc, DuplicateField)
                          else f"Invalid JSON or JSON nesting exceeds {self.max_depth} levels.")
                response = JSONResponse({"detail": detail}, status_code=status)
                await response(scope, receive, send)
                return
            if is_mcp and (fields := _misplaced_mcp_fields(parsed)):
                logger.warning("mcp_request_rejected code=misplaced_arguments fields=%s", ",".join(fields))
                request_id = parsed.get("id")
                if isinstance(request_id, str) and not request_id.isprintable():
                    request_id = None
                response = JSONResponse({
                    "jsonrpc": "2.0", "id": request_id if type(request_id) in (int, str) else None,
                    "error": {"code": -32602, "message": "Put calculation fields inside params.arguments: " + ", ".join(fields)},
                })
                await response(scope, receive, send)
                return

        consumed = False

        async def replay():
            nonlocal consumed
            if not consumed:
                consumed = True
                return message
            return await receive()

        await self.app(scope, replay, send)

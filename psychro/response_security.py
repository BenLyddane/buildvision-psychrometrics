"""Browser isolation and bounded in-process calculation concurrency.

The concurrency guard protects one worker's memory. Vercel WAF limits are still
required to stop abusive traffic before it invokes or scales the application.
"""

from starlette.datastructures import MutableHeaders
from starlette.responses import JSONResponse


CONTENT_SECURITY_POLICY = (
    "default-src 'self'; script-src 'self'; "
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; "
    "connect-src 'self'; object-src 'none'; base-uri 'none'; "
    "frame-ancestors 'none'; form-action 'self'"
)
SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    # Shared chart paths contain user inputs. Do not send them as referrers.
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
}


def content_security_policy(path):
    """Only the API documentation needs external scripts or inline bootstrap."""
    policy = CONTENT_SECURITY_POLICY
    if path == "/docs":
        policy = policy.replace(
            "script-src 'self'",
            "script-src 'self' https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js "
            "'sha256-QOOQu4W1oxGqd2nbXbxiA1Di6OHQOLQD+o+G9oWL8YY='",
        ).replace(
            "style-src 'self'", "style-src 'self' https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css"
        )
    elif path == "/docs/oauth2-redirect":
        policy = policy.replace(
            "script-src 'self'", "script-src 'self' 'sha256-Q8NLdUrRI6i0tSYa9s7b5KZd7Adbpcz558UgROi6Hy8='"
        )
    elif path == "/redoc":
        policy = policy.replace(
            "script-src 'self'", "script-src 'self' https://cdn.jsdelivr.net/npm/redoc@2/bundles/redoc.standalone.js"
        ) + "; worker-src 'self' blob:"
    if path in {"/docs", "/redoc"}:
        policy = policy.replace("img-src 'self' data:", "img-src 'self' data: https://fastapi.tiangolo.com")
    return policy


class SecurityHeadersMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def secure_send(message):
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for name, value in SECURITY_HEADERS.items():
                    headers[name] = value
                headers["Content-Security-Policy"] = content_security_policy(scope["path"])
                # Chart URLs and exports encode user-supplied calculation inputs.
                if scope["path"].startswith("/charts/") or scope["path"] == "/chart.html":
                    headers["X-Robots-Tag"] = "noindex, nofollow, noarchive"
            await send(message)

        await self.app(scope, receive, secure_send)


class CalculationConcurrencyMiddleware:
    """Reject overload immediately instead of queuing more raster/report work."""

    def __init__(self, app, max_active=8):
        self.app = app
        self.max_active = max_active
        self.active = 0

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path, method = scope["path"], scope["method"]
        calculation = (
            method == "POST" and (path.startswith("/api/") or path.rstrip("/") == "/mcp")
        ) or (method == "GET" and path.startswith("/charts/"))
        if not calculation:
            return await self.app(scope, receive, send)
        # ASGI runs these counter operations without yielding on one event loop.
        if self.active >= self.max_active:
            response = JSONResponse(
                {"detail": "The calculation service is busy. Please retry shortly."},
                status_code=503,
                headers={"Retry-After": "3", "Cache-Control": "no-store"},
            )
            return await response(scope, receive, send)
        self.active += 1
        try:
            await self.app(scope, receive, send)
        finally:
            self.active -= 1

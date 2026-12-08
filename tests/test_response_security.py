"""Browser protections must also cover errors and avoid breaking API docs."""

import asyncio
import base64
import hashlib
import json
from pathlib import Path
import re

from fastapi.testclient import TestClient
import httpx
from starlette.responses import Response

from app import app
from psychro.response_security import (
    CalculationConcurrencyMiddleware, CONTENT_SECURITY_POLICY, SECURITY_HEADERS,
)


def test_security_headers_cover_pages_errors_and_mcp_rejections():
    client = TestClient(app)
    for path in ("/", "/chart.html", "/api/health", "/missing-file", "/charts/invalid.svg", "/mcp"):
        response = client.get(path)
        for name, value in SECURITY_HEADERS.items():
            assert response.headers[name] == value
        policy = response.headers["content-security-policy"]
        assert "script-src 'self';" in policy
        assert "frame-ancestors 'none'" in policy
        assert "object-src 'none'" in policy
        assert "base-uri 'none'" in policy


def test_docs_allow_only_the_expected_inline_bootstrap_hashes():
    client = TestClient(app)
    for path in ("/docs", "/docs/oauth2-redirect", "/redoc"):
        response = client.get(path)
        assert response.status_code == 200
        policy = response.headers["content-security-policy"]
        script_policy = next(part for part in policy.split(";") if part.strip().startswith("script-src"))
        assert "'unsafe-inline'" not in script_policy
        assert "'unsafe-eval'" not in script_policy
        for attributes, body in re.findall(r"<script([^>]*)>(.*?)</script>", response.text, re.S):
            source = re.search(r'src="([^"]+)"', attributes)
            if source:
                assert source.group(1) in script_policy
            elif body.strip():
                digest = base64.b64encode(hashlib.sha256(body.encode()).digest()).decode()
                assert f"'sha256-{digest}'" in script_policy


def test_vercel_static_pages_receive_the_same_security_policy():
    config = json.loads((Path(__file__).resolve().parents[1] / "vercel.json").read_text())
    rules = {rule["source"]: {header["key"]: header["value"] for header in rule["headers"]}
             for rule in config["headers"]}
    assert rules["/(.*)"] == SECURITY_HEADERS
    for path in ("/", "/index.html", "/chart.html", "/charts/(.*)"):
        assert rules[path]["Content-Security-Policy"] == CONTENT_SECURITY_POLICY


def test_concurrent_work_is_bounded_without_blocking_health_checks():
    async def run():
        entered, release = asyncio.Event(), asyncio.Event()

        async def downstream(scope, receive, send):
            if scope["path"].startswith("/charts/"):
                entered.set()
                await release.wait()
            await Response("ok")(scope, receive, send)

        guard = CalculationConcurrencyMiddleware(downstream, max_active=1)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=guard), base_url="http://testserver") as client:
            first = asyncio.create_task(client.get("/charts/valid.png"))
            await entered.wait()
            for path in ("/charts/other.pdf", "/api/calculate", "/mcp"):
                method = "GET" if path.startswith("/charts/") else "POST"
                response = await client.request(method, path)
                assert response.status_code == 503
                assert response.headers["retry-after"] == "3"
                assert response.headers["cache-control"] == "no-store"
            assert (await client.get("/api/health")).status_code == 200
            release.set()
            assert (await first).status_code == 200
            assert (await client.post("/api/calculate")).status_code == 200
            assert guard.active == 0

    asyncio.run(run())


def test_failed_work_releases_its_concurrency_slot():
    async def downstream(scope, receive, send):
        raise ValueError("failed calculation")

    guard = CalculationConcurrencyMiddleware(downstream, max_active=1)

    async def run():
        try:
            await guard({"type": "http", "path": "/api/calculate", "method": "POST"}, None, None)
        except ValueError:
            pass
        assert guard.active == 0

    asyncio.run(run())

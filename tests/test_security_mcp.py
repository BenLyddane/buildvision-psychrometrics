"""Public MCP must not retain idle streams or break normal JSON clients."""

import asyncio
import json

import pytest
from fastapi.testclient import TestClient
from mcp.server.fastmcp import FastMCP
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import Response

from app import app
from psychro.mcp_server import mcp, state_tool
from psychro.security import JSONShapeGuard, MCPTransportGuard


@pytest.fixture(scope="module")
def guarded_client():
    # Each SDK session manager can only run once. Use the service's real tool
    # and transport settings in a fresh instance, leaving the application's
    # singleton available for the separate full API integration suite.
    server = FastMCP("BuildVision Psychrometrics", json_response=True, stateless_http=True,
                     transport_security=mcp.settings.transport_security)
    server.add_tool(state_tool, name="calculate_state")
    transport = CORSMiddleware(server.streamable_http_app(), allow_origins=["*"],
                               allow_methods=["POST", "OPTIONS"], allow_headers=["*"])
    with TestClient(MCPTransportGuard(JSONShapeGuard(transport))) as client:
        yield client


@pytest.mark.parametrize("path", ["/mcp", "/mcp/"])
@pytest.mark.parametrize("method", ["GET", "HEAD"])
def test_unused_mcp_streams_rejected_before_transport_dispatch(path, method):
    async def unexpected_dispatch(scope, receive, send):
        pytest.fail("Idle MCP requests must not reach the application or session manager")

    client = TestClient(MCPTransportGuard(unexpected_dispatch))
    response = client.request(method, path, headers={"Accept": "text/event-stream"})
    assert response.status_code == 405
    assert response.headers["allow"] == "POST, OPTIONS"
    assert response.content == b""


@pytest.mark.parametrize("path", ["/mcp", "/mcp/"])
def test_mcp_json_initialization_and_tool_call_still_work(guarded_client, path):
    headers = {"Accept": "application/json, text/event-stream"}
    initialized = guarded_client.post(path, headers=headers, follow_redirects=False, json={
        "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": "2025-03-26", "capabilities": {},
            "clientInfo": {"name": "security-test", "version": "1.0"},
        },
    })
    assert initialized.status_code == 200
    assert initialized.headers["content-type"].startswith("application/json")
    assert initialized.json()["result"]["serverInfo"]["name"] == "BuildVision Psychrometrics"

    calculated = guarded_client.post(path, headers=headers, follow_redirects=False, json={
        "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
            "name": "calculate_state", "arguments": {
                "state": {"dry_bulb": 25, "relative_humidity": 50},
                "include_image": False,
            },
        },
    })
    assert calculated.status_code == 200
    result = calculated.json()["result"]
    assert result.get("isError") is not True
    assert result["structuredContent"]["states"][0]["dry_bulb"] == 25


@pytest.mark.parametrize("accept, expected", [
    (None, 200),
    ("*/*", 200),
    ("application/*", 200),
    ("Application/JSON", 200),
    ("application/json;q=0.5, */*;q=0", 200),
    ("text/event-stream", 406),
    ("*/*;q=0", 406),
    ("application/*;q=0, */*", 406),
    ("*/*, application/json;q=0", 406),
    ("application/json;q=0.0, text/event-stream", 406),
])
def test_mcp_discovery_respects_json_accept_preferences(guarded_client, accept, expected):
    request = guarded_client.build_request("POST", "/mcp/", json={
        "jsonrpc": "2.0", "id": 1, "method": "tools/list",
    })
    if accept is None:
        request.headers.pop("accept", None)
    else:
        request.headers["accept"] = accept
    response = guarded_client.send(request, follow_redirects=False)
    assert response.status_code == expected
    if expected == 200:
        assert response.json()["result"]["tools"][0]["name"] == "calculate_state"
    else:
        assert "error" in response.json()


def test_mcp_browser_preflight_still_works(guarded_client):
    response = guarded_client.options("/mcp", headers={
        "Origin": "https://client.example",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,mcp-protocol-version",
    })
    assert response.status_code == 200
    assert "POST" in response.headers["access-control-allow-methods"]


def test_guard_does_not_restrict_other_get_routes():
    response = TestClient(MCPTransportGuard(app)).get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


async def echo_body(scope, receive, send):
    body = await Request(scope, receive).body()
    await Response(body, media_type="application/json")(scope, receive, send)


@pytest.mark.parametrize("path,status", [("/mcp", 400), ("/api/calculate", 422)])
@pytest.mark.parametrize("depth", [33, 10000])
def test_excessive_json_nesting_rejected_before_dispatch(path, status, depth):
    async def unexpected_dispatch(scope, receive, send):
        pytest.fail("Deep JSON must not reach the decoder or application")

    client = TestClient(JSONShapeGuard(unexpected_dispatch))
    response = client.post(path, content="[" * depth + "0" + "]" * depth,
                           headers={"Content-Type": "application/json"})
    assert response.status_code == status
    assert "32 levels" in response.json()["detail"]


def test_json_at_depth_limit_and_escaped_strings_are_unchanged():
    client = TestClient(JSONShapeGuard(echo_body))
    value = 'brackets [ ] { } ' * 50 + 'escaped quotes " and backslash \\ end'
    body = "[" * 31 + json.dumps({"text": value}) + "]" * 31
    response = client.post("/api/calculate", content=body, headers={"Content-Type": "application/json"})
    assert response.status_code == 200
    assert response.text == body


@pytest.mark.parametrize("content", [b'{"a":', b'"\xff"', '{"a":1}'.encode("utf-16")])
def test_malformed_json_rejected_without_parser_exception(content):
    client = TestClient(JSONShapeGuard(echo_body))
    response = client.post("/mcp", content=content, headers={"Content-Type": "application/json"})
    assert response.status_code == 400


@pytest.mark.parametrize("content_type", [None, "application/json", "application/problem+json"])
def test_json_shape_guard_covers_all_fastapi_json_media_types(content_type):
    headers = {"Content-Type": content_type} if content_type else {}
    response = TestClient(JSONShapeGuard(echo_body)).post("/api/calculate", content="[" * 33 + "0" + "]" * 33,
                                                         headers=headers)
    assert response.status_code == 422


@pytest.mark.parametrize("content_length", [None, "1"])
def test_json_guard_preserves_sdk_body_limit_for_streamed_requests(content_length):
    headers = {"Content-Type": "application/json"}
    if content_length is not None:
        headers["Content-Length"] = content_length
    response = TestClient(JSONShapeGuard(echo_body)).post("/mcp", content=iter([b"x" * 32000, b"x" * 34000]),
                                                         headers=headers)
    assert response.status_code == 413


def test_slow_request_body_is_rejected_before_application_dispatch():
    async def run():
        events = []

        async def unexpected_dispatch(scope, receive, send):
            pytest.fail("Incomplete request body must not reach the application")

        async def receive():
            await asyncio.sleep(.05)
            return {"type": "http.request", "body": b"{", "more_body": True}

        async def send(message):
            events.append(message)

        await JSONShapeGuard(unexpected_dispatch, body_timeout=.01)(
            {"type": "http", "method": "POST", "path": "/mcp", "headers": []}, receive, send)
        assert events[0]["type"] == "http.response.start"
        assert events[0]["status"] == 408

    asyncio.run(run())

"""Usage counters and failure-only, redacted MCP diagnostics."""

import asyncio
from dataclasses import asdict
from datetime import datetime, timezone
import json
import logging
import time

import pytest
from fastapi.testclient import TestClient
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import CallToolResult, TextContent
from starlette.requests import Request

from psychro import usage
from psychro.mcp_server import equation_calculation_tool, state_tool, process_tool, simulate_tool


class MemoryRecorder:
    def __init__(self):
        self.events = []

    async def record(self, event):
        self.events.append(event)


@pytest.fixture
def recorder(monkeypatch):
    monkeypatch.setenv("VERCEL_ENV", "production")
    monkeypatch.setenv("USAGE_ENABLED", "true")
    monkeypatch.setenv("USAGE_SECRET", "test-usage-secret-never-in-events")
    monkeypatch.setenv("USAGE_INTERNAL_TOKEN", "test-internal-token-never-in-events")
    sink = MemoryRecorder()
    usage.configure_recorder(sink)
    yield sink
    usage.configure_recorder(None)


@pytest.fixture
def client(recorder):
    server = usage.UsageFastMCP("Usage test", json_response=True, stateless_http=True,
        transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False))

    @server.tool()
    def echo(value: str) -> dict[str, str]:
        return {"echoed": value}

    @server.tool()
    def logical_failure() -> CallToolResult:
        return CallToolResult(isError=True, content=[TextContent(type="text", text="private failure content")])

    @server.tool()
    def raises_error(value: int) -> dict:
        raise ValueError("private exception contents")

    @server.tool()
    def invalid_output() -> dict[str, str]:
        return "private invalid output"

    @server.tool()
    def broken() -> dict:
        raise RuntimeError("private exception")

    server.add_tool(state_tool, name="calculate_state")
    server.add_tool(process_tool, name="calculate_process")
    server.add_tool(simulate_tool, name="simulate_process")
    server.add_tool(equation_calculation_tool, name="calculate_equation")

    with TestClient(server.streamable_http_app(), headers={
        "Accept": "application/json, text/event-stream", "User-Agent": "Codex/1.0 private-client-detail",
        "x-vercel-forwarded-for": "203.0.113.47", "Authorization": "Bearer private-authorization",
    }) as transport:
        yield transport


def call(client, name, arguments=None, headers=None):
    return client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": name, "arguments": arguments or {}}}, headers=headers)


def test_actual_tool_call_counts_once_without_internal_discovery(client, recorder):
    response = call(client, "echo", {"value": "private calculation input"})
    assert response.status_code == 200
    assert response.json()["result"]["structuredContent"] == {"echoed": "private calculation input"}
    assert len(recorder.events) == 1
    event = recorder.events[0]
    assert event.method == "tools/call"
    assert event.tool == "echo"
    assert event.outcome == "success"
    assert event.error_kind is None
    assert event.duration_ms >= 0
    assert event.client_family == "codex"
    assert len(event.source_hash) == 64
    assert not event.internal
    assert event.timestamp.endswith("Z")
    serialized = json.dumps(asdict(event))
    for private in ["203.0.113.47", "private", "Authorization", "arguments", "structuredContent", "test-usage-secret"]:
        assert private not in serialized


@pytest.mark.parametrize("name,args,kind", [
    ("logical_failure", {}, "tool_error"),
    ("raises_error", {"value": 1}, "invalid_arguments"),
    ("raises_error", {"value": "invalid private value"}, "invalid_arguments"),
    ("invalid_output", {}, "output_error"),
    ("broken", {}, "internal_error"),
    ("private-unknown-name", {}, "unknown_tool"),
])
def test_logical_validation_execution_and_unknown_errors_count_as_failures(client, recorder, name, args, kind):
    response = call(client, name, args)
    assert response.status_code == 200
    assert response.json()["result"]["isError"] is True
    assert len(recorder.events) == 1
    event = recorder.events[0]
    assert event.outcome == "error"
    assert event.error_kind == kind
    assert event.tool == ("unknown" if kind == "unknown_tool" else name)
    assert "private" not in json.dumps(asdict(event))


@pytest.mark.parametrize("enabled", ["true", "false"])
def test_unregistered_tool_name_never_enters_sdk_or_application_logs(client, recorder, caplog, monkeypatch, enabled):
    monkeypatch.setenv("USAGE_ENABLED", enabled)
    with caplog.at_level(logging.INFO):
        result = call(client, "private-client-supplied-name", {"secret": "value"}).json()["result"]
    assert result["isError"] and "tools/list" in result["content"][0]["text"]
    assert "private-client-supplied-name" not in caplog.text
    assert len(recorder.events) == int(enabled == "true")


def test_failed_call_logs_numeric_reproduction_without_labels_or_exception_text(client, recorder, caplog):
    args = {"state": {"label": "private label", "relative_humidity": 105, "dry_bulb": 76,
                      "private field": "private value"}, "units": "IP"}
    assert call(client, "calculate_state", args).json()["result"]["isError"]
    event, = recorder.events
    assert event.error_kind == "invalid_arguments"
    assert event.diagnostic["arguments"] == {"state": {"relative_humidity": 105, "dry_bulb": 76}, "units": "IP"}
    assert {"path": ["state", "relative_humidity"], "code": "less_than_equal"} in event.diagnostic["issues"]
    log, = [r.getMessage() for r in caplog.records if r.name == usage.logger.name]
    assert json.loads(log.removeprefix("mcp_tool_failure ")) == {"event_id": event.event_id, **event.diagnostic}
    for secret in ("private", "203.0.113.47", "Bearer", "input_value", event.source_hash):
        assert secret not in log


def test_rejected_physics_distinct_from_validation_and_success(client, recorder, caplog):
    args = {"state": {"dry_bulb": 25, "dew_point": 30}, "include_image": False}
    assert call(client, "calculate_state", args).json()["result"]["isError"]
    rejected, = recorder.events
    assert rejected.error_kind == "calculation_rejected"
    assert rejected.diagnostic["arguments"] == args
    assert rejected.diagnostic["issues"][0]["code"] == "dew_point_above_dry_bulb"
    assert rejected.diagnostic["issues"][0]["source"].startswith("engine.py:")
    caplog.clear()
    corrected = {"dry_bulb": 25, "dew_point": 20, "include_image": False}
    assert not call(client, "calculate_state", corrected).json()["result"]["isError"]
    assert recorder.events[-1].diagnostic is None
    call(client, "calculate_state", args, {"x-psychro-internal-usage": "test-internal-token-never-in-events"})
    assert recorder.events[-1].internal and recorder.events[-1].diagnostic is None
    assert "mcp_tool_failure" not in caplog.text


def test_reproducible_issues_retain_public_field_names_and_original_array_lengths(client, recorder):
    call(client, "calculate_equation", {"calculator_id": "hvac-sensible-cfm",
                                       "inputs": {"cfm": "private", "private": "other"}})
    issues = recorder.events[-1].diagnostic["issues"]
    assert [item["path"] for item in issues] == [["request", "inputs", "cfm"], ["request", "inputs", "?"]]
    call(client, "calculate_process", {"states": [{"dry_bulb": 22, "relative_humidity": 40}] * 13})
    recorded = recorder.events[-1].diagnostic
    assert recorded["issues"] == [{"code": "too_long", "path": ["request", "states"], "actual_length": 13}]
    assert len(recorded["arguments"]["states"]) == 12


def test_diagnostic_failure_preserves_original_response_and_count(client, recorder, monkeypatch, caplog):
    def failed(*args):
        raise RuntimeError("private")

    monkeypatch.setattr(usage, "diagnostic", failed)
    result = call(client, "calculate_state", {"state": {"dry_bulb": 25}}).json()["result"]
    assert result["isError"] and "exactly two" in result["content"][0]["text"]
    event, = recorder.events
    assert event.outcome == "error" and event.diagnostic is None
    assert "mcp_diagnostic_failed" in caplog.text and "private" not in caplog.text


def test_discovery_is_separate_and_initialize_is_not_a_tool_call(client, recorder):
    initialized = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "test", "version": "1"}}})
    assert initialized.status_code == 200
    assert recorder.events == []
    for method in ["tools/list", "resources/list", "resources/templates/list", "prompts/list"]:
        response = client.post("/mcp", json={"jsonrpc": "2.0", "id": 2, "method": method, "params": {}})
        assert response.status_code == 200
    assert [event.method for event in recorder.events] == ["tools/list", "resources/list", "resources/templates/list", "prompts/list"]
    assert all(event.tool is None and event.outcome == "success" for event in recorder.events)
    assert len({event.event_id for event in recorder.events}) == 4


@pytest.mark.parametrize("environment,enabled", [("preview", "true"), ("development", "true"), ("", "true"),
                                                   ("production", "false"), ("production", "")])
def test_usage_is_disabled_outside_explicit_production(client, recorder, monkeypatch, environment, enabled):
    monkeypatch.setenv("VERCEL_ENV", environment)
    monkeypatch.setenv("USAGE_ENABLED", enabled)
    assert call(client, "echo", {"value": "ok"}).status_code == 200
    assert recorder.events == []


@pytest.mark.parametrize("token,expected", [("test-internal-token-never-in-events", True), ("true", False), ("", False)])
def test_only_secret_internal_marker_excludes_smoke_calls(client, recorder, token, expected):
    assert call(client, "echo", {"value": "ok"}, {"x-psychro-internal-usage": token}).status_code == 200
    assert recorder.events[0].internal is expected
    assert "test-internal-token" not in json.dumps(asdict(recorder.events[0]))


def http_request(headers):
    return Request({"type": "http", "headers": [(key.encode(), value.encode()) for key, value in headers.items()]})


def test_source_hash_rotates_at_new_york_monday_and_never_uses_arbitrary_forwarded_headers(recorder, monkeypatch):
    req = http_request({"x-vercel-forwarded-for": "203.0.113.47", "user-agent": "Codex/1.0"})
    before = datetime(2026, 12, 7, 4, 59, tzinfo=timezone.utc)
    after = datetime(2026, 12, 7, 5, 0, tzinfo=timezone.utc)
    first = usage.request_identity(req, before)
    assert first["source_week"] == "2026-11-30"
    assert usage.request_identity(req, before) == first
    second = usage.request_identity(req, after)
    assert second["source_week"] == "2026-12-07"
    assert second["source_hash"] != first["source_hash"]
    for address in ["untrusted string", "203.0.113.47, 203.0.113.48", "fe80::1%eth0"]:
        assert usage.request_identity(http_request({"x-vercel-forwarded-for": address}), after)["source_hash"] is None
    assert usage.request_identity(http_request({"x-forwarded-for": "203.0.113.47"}), after)["source_hash"] is None
    monkeypatch.delenv("USAGE_SECRET")
    assert usage.request_identity(req, after)["source_hash"] is None


@pytest.mark.parametrize("name,expected", [("", "unknown"), ("private-customer-name", "other"), ("Claude-Code/2", "claude"),
    ("Cursor/1", "cursor"), ("python-httpx/1", "python"), ("node", "node"), ("ChatGPT-User/1", "chatgpt"),
    ("OpenAI Codex/1", "codex"), ("codex_cli_rs/1", "codex")])
def test_client_family_has_only_bounded_labels(name, expected):
    assert usage.client_family(name) == expected


def test_storage_failure_preserves_response_and_logs_only_safe_marker(client, recorder, caplog):
    class FailingRecorder:
        async def record(self, event):
            raise RuntimeError("private token and connection string")
    usage.configure_recorder(FailingRecorder())
    with caplog.at_level(logging.WARNING, logger=usage.logger.name):
        response = call(client, "echo", {"value": "ok"})
    assert response.json()["result"]["structuredContent"] == {"echoed": "ok"}
    records = [record for record in caplog.records if record.name == usage.logger.name]
    assert [record.getMessage() for record in records] == ["usage_record_failed"]
    assert all(record.exc_info is None for record in records)


def test_slow_recorder_is_cancelled_and_cannot_hold_the_calculation(client, recorder, monkeypatch, caplog):
    class SlowRecorder:
        cancelled = False
        async def record(self, event):
            try:
                await asyncio.sleep(10)
            finally:
                self.cancelled = True
    slow = SlowRecorder()
    usage.configure_recorder(slow)
    monkeypatch.setattr(usage, "RECORD_TIMEOUT_SECONDS", .01)
    started = time.monotonic()
    response = call(client, "echo", {"value": "ok"})
    assert time.monotonic() - started < .5
    assert response.json()["result"]["structuredContent"] == {"echoed": "ok"}
    assert slow.cancelled
    assert "usage_record_failed" in caplog.text


def test_cancelled_tool_call_is_not_reported_as_success(recorder):
    async def cancelled(request):
        raise asyncio.CancelledError
    server = usage.UsageFastMCP("Cancellation test")
    handler = server._usage_handler(cancelled, "tools/list")
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(handler(object()))
    assert recorder.events == []

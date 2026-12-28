"""Production usage counters and redacted diagnostics for failed MCP tools.

MCP tool events describe completed protocol calls, including logical errors.
Discovery events are separate and SDK-internal tool-cache reads are excluded.
Initialization and transport requests are not counted here. Anonymous sources
are weekly, pseudonymous network/client-family combinations, never people.
"""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import logging
import os
import re
import time
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from functools import wraps
from traceback import walk_tb
from typing import Protocol
from uuid import uuid4
from zoneinfo import ZoneInfo

import anyio
from mcp import types
from mcp.server.fastmcp import FastMCP
from mcp.server.fastmcp.exceptions import ToolError
from pydantic import ValidationError

from psychro.mcp_arguments import ArgumentError, calculation_arguments
from psychro.mcp_failures import diagnostic, failure_details

logger = logging.getLogger("buildvision.psychrometrics.usage")
REPORT_TIMEZONE = ZoneInfo("America/New_York")
RECORD_TIMEOUT_SECONDS = .75


@dataclass(frozen=True)
class UsageEvent:
    event_id: str
    timestamp: str
    channel: str
    method: str
    tool: str | None
    outcome: str
    error_kind: str | None
    duration_ms: float
    client_family: str
    source_hash: str | None
    source_week: str
    internal: bool = False
    diagnostic: dict | None = None


@dataclass
class _CallFailure:
    error: Exception | None = None
    output_error: bool = False


# The low-level SDK converts ToolError into isError before the usage handler
# sees the result. Keep the typed cause local to this single async dispatch.
_failure: ContextVar[_CallFailure | None] = ContextVar("mcp_failure", default=None)


class UsageRecorder(Protocol):
    async def record(self, event: UsageEvent) -> None:
        """Persist one event. Implementations must cooperate with cancellation."""


_recorder: UsageRecorder | None = None


def configure_recorder(recorder: UsageRecorder | None) -> None:
    global _recorder
    _recorder = recorder


def usage_enabled() -> bool:
    return os.getenv("VERCEL_ENV") == "production" and os.getenv("USAGE_ENABLED", "").lower() in {"1", "true"}


def source_week(instant: datetime) -> str:
    """Monday's local date, shared with the report's New York calendar week."""
    local_date = instant.astimezone(REPORT_TIMEZONE).date()
    return (local_date - timedelta(days=local_date.weekday())).isoformat()


def client_family(value: str | None) -> str:
    text = str(value or "")[:512].lower()
    if not text.strip():
        return "unknown"
    for family, pattern in (
        ("codex", r"\bcodex(?:\b|_)"),
        ("chatgpt", r"\b(?:chatgpt|openai)\b"),
        ("claude", r"\b(?:claude|anthropic)\b"),
        ("cursor", r"\bcursor\b"),
        ("opencode", r"\bopencode\b"),
        ("python", r"\b(?:python|httpx|aiohttp)\b"),
        ("node", r"\b(?:node|nodejs|undici)\b"),
        ("go", r"\bgo-http-client\b"),
        ("curl", r"\bcurl\b"),
        ("browser", r"\b(?:mozilla|chrome|firefox|safari)\b"),
    ):
        if re.search(pattern, text):
            return family
    return "other"


def request_identity(request, instant: datetime, client_name: str | None = None) -> dict:
    """Reduce HTTP metadata immediately; no raw address or header leaves here."""
    week = source_week(instant)
    headers = request.headers if request is not None else {}
    family = client_family(client_name or headers.get("user-agent"))
    secret = os.getenv("USAGE_SECRET", "")
    source = None
    # Vercel supplies this header independently of arbitrary forwarded headers.
    # Do not use client-supplied X-Forwarded-For or MCP _meta client identifiers.
    raw_ip = headers.get("x-vercel-forwarded-for", "")
    if usage_enabled() and secret and raw_ip and len(raw_ip) <= 64 and "%" not in raw_ip:
        try:
            address = str(ipaddress.ip_address(raw_ip.strip()))
        except ValueError:
            pass
        else:
            weekly_key = hmac.digest(secret.encode(), f"psychro-usage:{week}".encode(), "sha256")
            source = hmac.new(weekly_key, f"{address}\n{family}".encode(), hashlib.sha256).hexdigest()
    expected = os.getenv("USAGE_INTERNAL_TOKEN", "")
    supplied = headers.get("x-psychro-internal-usage", "")
    internal = bool(expected and supplied and len(supplied) <= 4096
                    and hmac.compare_digest(expected.encode(), supplied.encode()))
    return {"client_family": family, "source_hash": source, "source_week": week, "internal": internal}


async def record_usage(event: UsageEvent) -> None:
    """Bound recorder work and omit exception text, which may contain secrets."""
    recorder = _recorder
    if recorder is None or not usage_enabled():
        return
    try:
        with anyio.fail_after(RECORD_TIMEOUT_SECONDS):
            await recorder.record(event)
    except Exception:
        logger.warning("usage_record_failed")


class UsageFastMCP(FastMCP):
    """Observe the final SDK result, including validation and isError failures."""

    async def call_tool(self, name, arguments):
        try:
            return await super().call_tool(name, calculation_arguments(name, arguments))
        except (ToolError, ArgumentError) as exc:
            failure = _failure.get()
            if failure is not None:
                failure.error = exc if isinstance(exc, ArgumentError) else exc.__cause__
                if isinstance(failure.error, ValidationError):
                    # SDK result conversion happens after the argument model.
                    failure.output_error = any(frame.f_code.co_name == "convert_result"
                                               for frame, _ in walk_tb(failure.error.__traceback__))
            if isinstance(exc, ArgumentError):
                raise ToolError(str(exc)) from exc
            raise

    def _setup_handlers(self) -> None:
        super()._setup_handlers()
        # SDK 1.30 registers these protocol handlers before the HTTP app starts.
        # Wrapping the complete handler also includes output validation failures.
        for request_type, method in (
            (types.CallToolRequest, "tools/call"),
            (types.ListToolsRequest, "tools/list"),
            (types.ListResourcesRequest, "resources/list"),
            (types.ListResourceTemplatesRequest, "resources/templates/list"),
            (types.ListPromptsRequest, "prompts/list"),
        ):
            handler = self._mcp_server.request_handlers.get(request_type)
            if handler is not None:
                self._mcp_server.request_handlers[request_type] = self._usage_handler(handler, method)

    def _usage_handler(self, handler, method):
        @wraps(handler)
        async def observed(request):
            # The SDK calls its tools/list handler with None to fill its cache.
            if request is None:
                return await handler(request)
            tool = None
            known_tool = True
            rejected = None
            if method == "tools/call":
                name = request.params.name
                known_tool = self._tool_manager.get_tool(name) is not None
                tool = name if known_tool else "unknown"
                if not known_tool:
                    # The SDK logs the supplied tool name verbatim on a cache
                    # miss. Reject it here even when telemetry is disabled.
                    rejected = types.ServerResult(types.CallToolResult(isError=True, content=[
                        types.TextContent(type="text", text="Unknown tool. Use tools/list to see available names.")
                    ]))
            if not usage_enabled():
                return rejected if rejected is not None else await handler(request)
            started = time.monotonic()
            instant = datetime.now(timezone.utc)
            outcome, error_kind = "success", None
            failure = _CallFailure()
            token = _failure.set(failure)
            completed = False
            try:
                result = rejected if rejected is not None else await handler(request)
                completed = True
                if isinstance(result.root, types.CallToolResult) and result.root.isError:
                    outcome, error_kind = "error", "tool_error" if known_tool else "unknown_tool"
                    if result.root.content and isinstance(result.root.content[0], types.TextContent):
                        failure.output_error |= result.root.content[0].text.startswith("Output validation error:")
                return result
            except Exception as exc:
                completed = True
                outcome, error_kind = "error", "internal_error"
                failure.error = exc
                raise
            finally:
                _failure.reset(token)
                # Preserve client cancellation. An unfinished call is not a success.
                if completed:
                    duration_ms = max(0, (time.monotonic() - started) * 1000)
                    try:
                        try:
                            context = self._mcp_server.request_context
                        except LookupError:
                            context = None
                        params = context.session.client_params if context is not None else None
                        identity = request_identity(context.request if context is not None else None, instant,
                                                    params.clientInfo.name if params is not None else None)
                        event_id = uuid4().hex
                        details = None
                        if tool and outcome == "error" and not identity["internal"]:
                            try:
                                error_kind, issues = failure_details(failure.error, known=known_tool,
                                                                     output_error=failure.output_error)
                                details = diagnostic(tool, error_kind, issues, request.params.arguments or {})
                                logger.warning("mcp_tool_failure %s", json.dumps(
                                    {"event_id": event_id, **details}, allow_nan=False, separators=(",", ":")))
                            except Exception:
                                logger.warning("mcp_diagnostic_failed")
                        await record_usage(UsageEvent(
                            event_id=event_id, timestamp=instant.isoformat().replace("+00:00", "Z"),
                            channel="mcp", method=method, tool=tool, outcome=outcome, error_kind=error_kind,
                            duration_ms=round(duration_ms, 3), diagnostic=details, **identity,
                        ))
                    except Exception:
                        logger.warning("usage_metadata_failed")
        return observed

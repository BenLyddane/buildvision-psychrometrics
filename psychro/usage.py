"""Minimal production usage events, without calculation content or raw identity.

MCP tool events describe completed protocol calls, including logical errors.
Discovery events are separate and SDK-internal tool-cache reads are excluded.
Initialization and transport requests are not counted here. Anonymous sources
are weekly, pseudonymous network/client-family combinations, never people.
"""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import logging
import os
import re
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from functools import wraps
from typing import Protocol
from uuid import uuid4
from zoneinfo import ZoneInfo

import anyio
from mcp import types
from mcp.server.fastmcp import FastMCP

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
            if request is None or not usage_enabled() or _recorder is None:
                return await handler(request)
            started = time.monotonic()
            instant = datetime.now(timezone.utc)
            tool = None
            known_tool = True
            if method == "tools/call":
                name = request.params.name
                known_tool = self._tool_manager.get_tool(name) is not None
                tool = name if known_tool else "unknown"
            outcome, error_kind = "success", None
            completed = False
            try:
                result = await handler(request)
                completed = True
                if isinstance(result.root, types.CallToolResult) and result.root.isError:
                    outcome, error_kind = "error", "tool_error" if known_tool else "unknown_tool"
                return result
            except Exception:
                completed = True
                outcome, error_kind = "error", "internal_error"
                raise
            finally:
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
                        await record_usage(UsageEvent(
                            event_id=uuid4().hex, timestamp=instant.isoformat().replace("+00:00", "Z"),
                            channel="mcp", method=method, tool=tool, outcome=outcome, error_kind=error_kind,
                            duration_ms=round(duration_ms, 3), **identity,
                        ))
                    except Exception:
                        logger.warning("usage_metadata_failed")
        return observed

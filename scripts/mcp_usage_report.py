#!/usr/bin/env python3
"""Read private MCP usage aggregates or one day of sanitized failed tool calls."""

import argparse
import json
import os
import sys
from pathlib import Path

import httpx
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[1]
REPORT_URL = "https://buildvisionpsychrometrics.com/api/internal/mcp-usage-report"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--week-start", help="Monday date in America/New_York")
    parser.add_argument("--current-week", action="store_true")
    parser.add_argument("--failures", metavar="YYYY-MM-DD", help="View failed tool calls for one New York calendar day")
    args = parser.parse_args()
    if args.failures is not None and (args.week_start is not None or args.current_week):
        parser.error("--failures cannot be combined with weekly report options.")
    local = dotenv_values(ROOT / ".env.usage-report.local")
    secret = os.getenv("USAGE_REPORT_SECRET") or local.get("USAGE_REPORT_SECRET")
    if not secret:
        parser.exit(2, "Private usage report credential is not configured.\n")
    params = {}
    url = REPORT_URL
    if args.failures is not None:
        url += "/failures"
        params["date"] = args.failures
    if args.week_start:
        params["week_start"] = args.week_start
    if args.current_week:
        params["current_week"] = "true"
    try:
        with httpx.Client(timeout=20, follow_redirects=False) as client:
            response = client.get(url, params=params,
                                  headers={"Authorization": f"Bearer {secret}", "Accept": "application/json"})
        if response.status_code != 200:
            print(json.dumps({"status": "unavailable", "http_status": response.status_code,
                              "message": "Private report request failed. Do not interpret this as zero usage."}))
            return 1
        print(json.dumps(response.json(), indent=2, ensure_ascii=True))
        return 0
    except (httpx.HTTPError, ValueError):
        print(json.dumps({"status": "unavailable", "message": "Private report could not be retrieved."}))
        return 1


if __name__ == "__main__":
    sys.exit(main())

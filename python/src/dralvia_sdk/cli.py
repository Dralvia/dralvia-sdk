"""`dralvia-scan-url`: scan a URL or domain and fail a CI step on the result.

Exit codes:
  0  the verdict and flags are acceptable
  3  the verdict is in --fail-on, or a flag is at or above --fail-on-severity
  2  there is no verdict (configuration, network or API error, or an unfinished scan)

A temporary failure is tried once more before the command gives up. The API key is read from DRALVIA_API_KEY. Nothing else is required.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from typing import List, Optional, Sequence, Tuple

import requests

from . import DralviaApiError, DralviaClient, DralviaConfigError, DralviaError, DralviaTimeoutError

SEVERITIES = ("info", "low", "medium", "high", "critical")
VERDICTS = ("Safe", "Caution", "Avoid")
# A scan opens the site and can take longer than the client's general default.
SCAN_TIMEOUT_SECONDS = 120.0
RETRY_DELAY_SECONDS = 10.0
MAX_RETRY_DELAY_SECONDS = 60.0


def _parse(argv: Optional[Sequence[str]]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="dralvia-scan-url",
        description="Scan a URL or domain with Dralvia and fail when the result is not acceptable.",
    )
    parser.add_argument("target", help="URL or domain to scan")
    parser.add_argument(
        "--fail-on",
        default="Avoid",
        help="Comma-separated verdicts that fail the step: Safe, Caution, Avoid (default: Avoid)",
    )
    parser.add_argument(
        "--fail-on-severity",
        choices=SEVERITIES,
        default=None,
        help="Also fail when any flag has this severity or higher",
    )
    parser.add_argument("--force", action="store_true", help="Run a fresh scan instead of reusing a recent result")
    parser.add_argument("--output", help="Write the full JSON result to this file")
    parser.add_argument("--base-url", default=None, help="API base URL (default: DRALVIA_BASE_URL or the public API)")
    return parser.parse_args(argv)


def _blocking_flags(result: dict, threshold: Optional[str]) -> List[str]:
    if not threshold:
        return []
    floor = SEVERITIES.index(threshold)
    blocked = []
    for item in result.get("flag_details") or []:
        severity = str(item.get("severity") or "info").lower()
        if severity in SEVERITIES and SEVERITIES.index(severity) >= floor:
            blocked.append(f"{item.get('flag')} ({severity})")
    return blocked


def _unusable_reason(result: object, threshold: Optional[str]) -> Optional[str]:
    """Why this response cannot decide a CI step, or None when it can."""
    if not isinstance(result, dict):
        return "the scan result was not in the expected format"
    level, score, flags = result.get("risk_level"), result.get("score"), result.get("flags")
    if result.get("score_unavailable") or level == "unknown":
        reason = result.get("score_unavailable_reason") or "a check did not finish"
        return f"the scan did not finish ({reason})"
    valid_score = (
        isinstance(score, (int, float)) and not isinstance(score, bool)
        and math.isfinite(score) and 0 <= score <= 100
    )
    valid_flags = isinstance(flags, list) and all(isinstance(flag, str) for flag in flags)
    if level not in VERDICTS or not valid_score or not valid_flags:
        return "the scan result was not in the expected format"
    # Phishing sites often block scanners. Caution and Avoid rest on other evidence and
    # stand; only a Safe verdict is worthless when the page itself was never seen.
    if level == "Safe" and "content:scanner_blocked" in flags:
        return "the site blocked the scan, so a Safe result cannot be trusted"
    if threshold:
        details = result.get("flag_details")
        described = {
            item.get("flag") for item in details if isinstance(item, dict) and item.get("severity") in SEVERITIES
        } if isinstance(details, list) else set()
        if not set(flags) <= described:
            return "the result has findings without a severity, so --fail-on-severity cannot be checked"
    return None


def _retry_delay(exc: Exception) -> Optional[float]:
    """Seconds to wait before one more try, or None when trying again cannot help."""
    if isinstance(exc, DralviaApiError):
        if exc.status_code in (502, 503, 504):
            return RETRY_DELAY_SECONDS
        if exc.status_code == 429 and exc.error_code == "rate_limited":
            wait = exc.payload.get("retry_after_seconds")
            if isinstance(wait, (int, float)) and 0 <= wait <= MAX_RETRY_DELAY_SECONDS:
                return float(wait)
        return None
    if isinstance(exc, (DralviaTimeoutError, requests.exceptions.ConnectionError)):
        return RETRY_DELAY_SECONDS
    return None


def _describe(exc: Exception) -> str:
    """What went wrong, without the target URL: CI logs are often public."""
    if isinstance(exc, DralviaApiError):
        if exc.status_code == 401:
            return "Dralvia did not accept the API key (401). Check DRALVIA_API_KEY"
        detail = exc.payload.get("detail") if exc.status_code in (402, 429) else None
        return f"{exc}. {detail}" if isinstance(detail, str) else str(exc)
    if isinstance(exc, DralviaConfigError):
        return str(exc)
    if isinstance(exc, DralviaTimeoutError):
        return f"no answer after {exc.timeout:g} seconds"
    return "could not connect to Dralvia"


def _scan(client: DralviaClient, target: str, payload: dict) -> dict:
    try:
        result = client.scan_url(target, **payload)
    except (DralviaError, requests.exceptions.RequestException) as exc:
        delay = _retry_delay(exc)
        if delay is None:
            raise
    else:
        if not (isinstance(result, dict) and result.get("score_unavailable_reason") == "timeout"):
            return result
        delay = RETRY_DELAY_SECONDS
    time.sleep(delay)
    return client.scan_url(target, **payload)


def _fail_on(value: str) -> Tuple[set, set]:
    levels = {part.strip().lower() for part in value.split(",") if part.strip()}
    return levels, levels - {verdict.lower() for verdict in VERDICTS}


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = _parse(argv)
    failing_levels, unknown_levels = _fail_on(args.fail_on)
    if unknown_levels:
        print("dralvia-scan-url: --fail-on accepts Safe, Caution and Avoid", file=sys.stderr)
        return 2
    session = requests.Session()
    session.headers["X-Actor"] = "dralvia-scan-url"
    try:
        client = DralviaClient(base_url=args.base_url, timeout=SCAN_TIMEOUT_SECONDS, session=session)
        result = _scan(client, args.target, {"force_scan": True} if args.force else {})
    except (DralviaError, requests.exceptions.RequestException) as exc:
        print(f"dralvia-scan-url: scan failed: {_describe(exc)}", file=sys.stderr)
        return 2
    # Written before the checks below, so an unfinished scan can still be looked into.
    if args.output:
        try:
            with open(args.output, "w", encoding="utf-8") as handle:
                json.dump(result, handle, indent=2)
        except OSError as exc:
            print(f"dralvia-scan-url: could not write the result file: {exc.strerror}", file=sys.stderr)
            return 2
    unusable = _unusable_reason(result, args.fail_on_severity)
    if unusable:
        print(f"dralvia-scan-url: no verdict: {unusable}", file=sys.stderr)
        return 2
    level = result["risk_level"]
    print(f"Dralvia verdict: {level} (score {result['score']})")
    reasons = []
    if level.lower() in failing_levels:
        reasons.append(f"verdict {level} is in --fail-on")
    blocked = _blocking_flags(result, args.fail_on_severity)
    if blocked:
        reasons.append("flags at or above " + str(args.fail_on_severity) + ": " + ", ".join(blocked))
    for reason in reasons:
        print(f"FAIL: {reason}", file=sys.stderr)
    return 3 if reasons else 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())

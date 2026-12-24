"""The CI gate must never pass without a verdict, and never lose a real one."""
from __future__ import annotations

import json

import pytest
from requests.exceptions import ConnectionError

from dralvia_sdk import DralviaApiError, DralviaTimeoutError, cli

SAFE = {"risk_level": "Safe", "score": 5, "flags": [], "flag_details": []}
UNFINISHED = {
    "risk_level": "unknown", "score": None, "flags": ["headers:fetch_failed"], "flag_details": [],
    "score_unavailable": True, "score_unavailable_reason": "timeout",
}


class _Client:
    """Answers each call with the next item; exceptions are raised."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.calls = 0

    def scan_url(self, _url, **_payload):
        answer = self.answers[min(self.calls, len(self.answers) - 1)]
        self.calls += 1
        if isinstance(answer, Exception):
            raise answer
        return answer


@pytest.fixture
def run(monkeypatch):
    waits = []
    monkeypatch.setattr(cli.time, "sleep", waits.append)

    def _run(*answers, argv=()):
        client = _Client(*answers)
        client.waits = waits
        monkeypatch.setattr(cli, "DralviaClient", lambda **_kw: client)
        return cli.main(["https://example.com/private?token=abc", *argv]), client

    return _run


@pytest.mark.parametrize("result", [
    None, [], {}, {**SAFE, "risk_level": "Fine"}, {**SAFE, "score": True}, {**SAFE, "score": float("nan")},
    {**SAFE, "score": 101}, {**SAFE, "flags": None}, {**SAFE, "flags": [{}]},
    {**SAFE, "flags": ["content:scanner_blocked"]},
])
def test_no_verdict_is_exit_2(run, result):
    assert run(result)[0] == 2


@pytest.mark.parametrize("flag", ["content:scanner_blocked", "headers:fetch_failed"])
def test_avoid_stands_when_the_site_blocks_the_scanner(run, flag):
    # Phishing sites block scanners; the API still convicts them on other evidence.
    assert run({**SAFE, "risk_level": "Avoid", "score": 90, "flags": [flag]})[0] == 3


def test_safe_stands_when_only_the_header_check_failed(run):
    assert run({**SAFE, "flags": ["headers:fetch_failed"]})[0] == 0


def test_an_unfinished_scan_says_why_and_keeps_the_result_file(run, capsys, tmp_path):
    out = tmp_path / "scan.json"
    code, client = run({**UNFINISHED, "score_unavailable_reason": "dns_failed"}, argv=["--output", str(out)])
    assert (code, client.calls) == (2, 1)
    assert "did not finish (dns_failed)" in capsys.readouterr().err
    assert json.loads(out.read_text())["risk_level"] == "unknown"


def test_a_scan_that_ran_out_of_time_is_tried_once_more(run):
    assert run(UNFINISHED, SAFE)[0] == 0
    code, client = run(UNFINISHED)
    assert (code, client.calls) == (2, 2)


@pytest.mark.parametrize("error, wait", [
    (DralviaApiError(504, {}, "https://x"), 10.0),
    (DralviaApiError(429, {"error": "rate_limited", "retry_after_seconds": 37}, "https://x"), 37.0),
    (DralviaTimeoutError("https://x", 120), 10.0),
    (ConnectionError("private"), 10.0),
])
def test_temporary_failures_are_tried_once_more(run, error, wait):
    code, client = run(error, SAFE)
    assert (code, client.calls, client.waits) == (0, 2, [wait])


@pytest.mark.parametrize("error, message", [
    (DralviaApiError(403, {"required_scope": "scan"}, "https://x"), "missing the `scan` permission"),
    (DralviaApiError(429, {"error": "usage_limit", "detail": "Monthly scans used."}, "https://x"), "Monthly scans used."),
    (DralviaApiError(401, {"error": "not_found"}, "https://x"), "did not accept the API key"),
])
def test_lasting_failures_explain_themselves_and_are_not_repeated(run, capsys, error, message):
    code, client = run(error)
    assert (code, client.calls) == (2, 1)
    assert message in capsys.readouterr().err


@pytest.mark.parametrize("answer", [SAFE, ConnectionError("https://example.com/private?token=abc"),
                                    DralviaTimeoutError("https://example.com/private?token=abc", 120)])
def test_the_target_url_never_reaches_the_log(run, capsys, answer):
    run(answer)
    captured = capsys.readouterr()
    assert "token=abc" not in captured.out + captured.err


@pytest.mark.parametrize("details", [
    None, [], [{"flag": "other", "severity": "high"}], [{"flag": "finding", "severity": "unknown"}],
])
def test_severity_policy_needs_every_severity(run, details):
    result = {**SAFE, "flags": ["finding"], "flag_details": details}
    assert run(result, argv=["--fail-on-severity", "high"])[0] == 2
    assert run(result)[0] == 0


def test_the_blocking_finding_is_named(run, capsys):
    result = {**SAFE, "flags": ["finding"], "flag_details": [{"flag": "finding", "severity": "high"}]}
    assert run(result, argv=["--fail-on-severity", "high"])[0] == 3
    assert "finding (high)" in capsys.readouterr().err


def test_a_misspelled_verdict_does_not_scan(run):
    code, client = run(SAFE, argv=["--fail-on", "Aviod"])
    assert (code, client.calls) == (2, 0)


def test_an_unwritable_result_file_is_exit_2(run, tmp_path):
    assert run(SAFE, argv=["--output", str(tmp_path / "missing" / "scan.json")])[0] == 2

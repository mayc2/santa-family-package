#!/usr/bin/env python3
"""Read-only independent health and maintenance probe. Disabled until configured."""

from collections.abc import Callable, Mapping
import ipaddress
import json
import os
import re
import ssl
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, HTTPSHandler, Request, build_opener

MAX_RESPONSE_BYTES = 8_192
TIMEOUT_SECONDS = 15


class MonitorError(Exception):
    """Contains a closed diagnostic code, never a request or provider response."""


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        raise MonitorError("redirect_refused")


def origin(value: str) -> str:
    try:
        parsed = urlsplit(value)
        hostname = parsed.hostname or ""
        valid = (parsed.scheme == "https" and not parsed.username and not parsed.password
                 and not parsed.path and not parsed.query and not parsed.fragment and parsed.port is None
                 and value == f"https://{hostname}" and "." in hostname
                 and re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?", hostname)
                 and not hostname.endswith((".localhost", ".local", ".invalid", ".test", ".example"))
                 and all(label and len(label) <= 63 and not label.startswith("-") and not label.endswith("-") for label in hostname.split(".")))
        if not valid:
            raise ValueError()
        try:
            ipaddress.ip_address(hostname)
        except ValueError:
            return value
    except (TypeError, ValueError):
        pass
    raise MonitorError("invalid_origin_configuration")


def fetch_json(url: str, headers: Mapping[str, str]) -> dict:
    opener = build_opener(NoRedirects(), HTTPSHandler(context=ssl.create_default_context()))
    try:
        request = Request(url, headers={"Accept": "application/json", "Cache-Control": "no-store", **headers}, method="GET")
        with opener.open(request, timeout=TIMEOUT_SECONDS) as response:
            if response.geturl() != url or response.status != 200:
                raise MonitorError("unexpected_http_response")
            if response.headers.get_content_type() != "application/json":
                raise MonitorError("invalid_json_response")
            raw = response.read(MAX_RESPONSE_BYTES + 1)
            if len(raw) > MAX_RESPONSE_BYTES:
                raise MonitorError("response_too_large")
            data = json.loads(raw.decode("utf-8"))
            if not isinstance(data, dict):
                raise MonitorError("invalid_json_response")
            return data
    except HTTPError:
        raise MonitorError("http_request_failed") from None
    except (URLError, TimeoutError, OSError):
        raise MonitorError("network_request_failed") from None
    except (ValueError, UnicodeDecodeError):
        raise MonitorError("invalid_json_response") from None


def run_monitor(environment: Mapping[str, str], request_json: Callable[[str, Mapping[str, str]], dict] = fetch_json,
                now_ms: Callable[[], int] = lambda: int(time.time() * 1_000)) -> dict:
    if environment.get("MONITOR_ENABLED") != "true":
        return {"status": "disabled", "code": "monitor_not_enabled"}
    adult = origin(environment.get("MONITOR_ADULT_ORIGIN", ""))
    viewer = origin(environment.get("MONITOR_VIEWER_ORIGIN", ""))
    if adult == viewer:
        raise MonitorError("separate_origins_required")
    token = environment.get("MONITOR_TOKEN", "")
    if not re.fullmatch(r"[a-f0-9]{64}", token):
        raise MonitorError("monitor_credential_missing")
    raw_age = environment.get("MONITOR_MAX_AGE_SECONDS", "")
    if not re.fullmatch(r"[0-9]{2,4}", raw_age) or not 60 <= int(raw_age) <= 3_600:
        raise MonitorError("heartbeat_age_configuration_required")
    for label, base, service in [("adult", adult, "adult-api"), ("viewer", viewer, "viewer")]:
        try:
            result = request_json(f"{base}/health", {})
        except MonitorError as error:
            raise MonitorError(f"{label}_health_{error}") from None
        if result.get("status") != "ok" or result.get("service") != service:
            raise MonitorError(f"{label}_health_invalid")
    try:
        heartbeat = request_json(f"{adult}/api/monitor/heartbeat", {"Authorization": f"Bearer {token}"})
    except MonitorError as error:
        raise MonitorError(f"maintenance_{error}") from None
    if heartbeat.get("status") != "ok" or heartbeat.get("outcome") != "complete":
        raise MonitorError("maintenance_not_complete")
    completed = heartbeat.get("lastCompletedAt")
    now = now_ms()
    if isinstance(completed, bool) or not isinstance(completed, int) or completed < 0 or completed > now:
        raise MonitorError("maintenance_timestamp_invalid")
    if now - completed > int(raw_age) * 1_000:
        raise MonitorError("maintenance_heartbeat_stale")
    return {"status": "passed", "checks": ["adult_health", "viewer_health", "maintenance_heartbeat"]}


def main() -> int:
    try:
        print(json.dumps(run_monitor(os.environ), sort_keys=True))
        return 0
    except MonitorError as error:
        print(json.dumps({"status": "failed", "code": str(error)}, sort_keys=True))
        return 1
    except Exception:
        print(json.dumps({"status": "failed", "code": "monitor_internal_error"}, sort_keys=True))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

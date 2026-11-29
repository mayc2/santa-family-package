"""No-network tests for the independent monitor's credential and time boundaries."""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from unittest import TestCase, main
from unittest.mock import MagicMock, patch
from contextlib import redirect_stdout
from email.message import Message
from io import StringIO
from urllib.error import HTTPError
import json

spec = spec_from_file_location("project_monitor", Path(__file__).resolve().parents[2] / "scripts" / "monitor.py")
monitor = module_from_spec(spec)
spec.loader.exec_module(monitor)


class MonitorTests(TestCase):
    def setUp(self):
        self.environment = {"MONITOR_ENABLED": "true", "MONITOR_ADULT_ORIGIN": "https://adult.example.com",
                            "MONITOR_VIEWER_ORIGIN": "https://viewer.example.com", "MONITOR_TOKEN": "ab" * 32,
                            "MONITOR_MAX_AGE_SECONDS": "300"}
        self.calls = []
        self.heartbeat = {"status": "ok", "lastCompletedAt": 1_700_000_000_000, "outcome": "complete"}

    def request(self, url, headers):
        self.calls.append((url, headers))
        if url.endswith("/api/monitor/heartbeat"):
            return self.heartbeat
        return {"status": "ok", "service": "adult-api" if "adult." in url else "viewer"}

    def run_check(self, patch=None):
        return monitor.run_monitor({**self.environment, **(patch or {})}, self.request, lambda: 1_700_000_100_000)

    def test_disabled_monitor_makes_no_requests(self):
        self.assertEqual(monitor.run_monitor({}, self.request)["status"], "disabled")
        self.assertEqual(self.calls, [])

    def test_only_heartbeat_receives_the_dedicated_credential(self):
        self.assertEqual(self.run_check()["status"], "passed")
        self.assertEqual(len(self.calls), 3)
        self.assertEqual(self.calls[0][1], {})
        self.assertEqual(self.calls[1][1], {})
        self.assertEqual(self.calls[2][0], "https://adult.example.com/api/monitor/heartbeat")
        self.assertEqual(self.calls[2][1], {"Authorization": "Bearer " + self.environment["MONITOR_TOKEN"]})

    def test_unconfigured_or_unsafe_targets_never_receive_a_request(self):
        for value in ("", "http://adult.example.com", "https://adult.example.com/", "https://user:password@adult.example.com", "https://localhost", "https://127.0.0.1", "https://adult.invalid", "https://adult.example.com?token=x", "https://adult.example.com:443"):
            with self.subTest(value=value), self.assertRaises(monitor.MonitorError):
                self.run_check({"MONITOR_ADULT_ORIGIN": value})
        self.assertEqual(self.calls, [])

    def test_separate_origins_and_explicit_bounded_age_are_required(self):
        for patch in ({"MONITOR_VIEWER_ORIGIN": self.environment["MONITOR_ADULT_ORIGIN"]}, {"MONITOR_TOKEN": ""}, {"MONITOR_MAX_AGE_SECONDS": ""}, {"MONITOR_MAX_AGE_SECONDS": "59"}, {"MONITOR_MAX_AGE_SECONDS": "3601"}, {"MONITOR_MAX_AGE_SECONDS": "NaN"}):
            with self.subTest(patch=patch), self.assertRaises(monitor.MonitorError):
                self.run_check(patch)
        self.assertEqual(self.calls, [])

    def test_stale_future_missing_or_noncomplete_heartbeats_fail(self):
        for patch in ({"lastCompletedAt": 1_699_999_000_000}, {"lastCompletedAt": 1_700_000_100_001}, {"lastCompletedAt": None}, {"lastCompletedAt": True}, {"outcome": "running"}, {"outcome": "frozen"}, {"outcome": "failed"}):
            with self.subTest(patch=patch), self.assertRaises(monitor.MonitorError):
                self.heartbeat = {"status": "ok", "lastCompletedAt": 1_700_000_000_000, "outcome": "complete", **patch}
                self.run_check()

    def test_unhealthy_public_surface_stops_before_credentials_are_sent(self):
        with self.assertRaisesRegex(monitor.MonitorError, "adult_health_invalid"):
            monitor.run_monitor(self.environment, lambda url, headers: {"status": "ok", "service": "unexpected"})

    def test_redirect_handler_never_follows_location(self):
        with self.assertRaisesRegex(monitor.MonitorError, "redirect_refused"):
            monitor.NoRedirects().redirect_request(None, None, 302, "Found", {}, "https://unrelated.example.com")

    def test_http_reader_bounds_responses_and_rejects_nonobject_json(self):
        for raw, content_type, expected in ((b"x" * (monitor.MAX_RESPONSE_BYTES + 1), "application/json", "response_too_large"),
                                             (b"[]", "application/json", "invalid_json_response"),
                                             (b"not-json", "application/json", "invalid_json_response"),
                                             (b"{}", "text/html", "invalid_json_response")):
            with self.subTest(expected=expected):
                response = MagicMock()
                response.__enter__.return_value = response
                response.status = 200
                response.geturl.return_value = "https://adult.example.com/health"
                response.headers = Message()
                response.headers["Content-Type"] = content_type
                response.read.return_value = raw
                opener = MagicMock()
                opener.open.return_value = response
                with patch.object(monitor, "build_opener", return_value=opener), self.assertRaisesRegex(monitor.MonitorError, expected):
                    monitor.fetch_json("https://adult.example.com/health", {})
                self.assertEqual(opener.open.call_args.kwargs["timeout"], 15)
                if response.read.called:
                    response.read.assert_called_once_with(monitor.MAX_RESPONSE_BYTES + 1)

    def test_http_errors_do_not_disclose_remote_text_or_urls(self):
        opener = MagicMock()
        opener.open.side_effect = HTTPError("https://adult.example.com/private-token", 500, "private-response", {}, None)
        with patch.object(monitor, "build_opener", return_value=opener), self.assertRaises(monitor.MonitorError) as caught:
            monitor.fetch_json("https://adult.example.com/health", {})
        self.assertEqual(str(caught.exception), "http_request_failed")

    def test_unexpected_exceptions_use_a_closed_output_code(self):
        output = StringIO()
        with patch.object(monitor, "run_monitor", side_effect=RuntimeError("private-token-and-body")), redirect_stdout(output):
            self.assertEqual(monitor.main(), 1)
        self.assertEqual(json.loads(output.getvalue()), {"status": "failed", "code": "monitor_internal_error"})


if __name__ == "__main__":
    main()

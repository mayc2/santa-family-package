"""Local HTTP smoke must never follow a remote target or disclose response data."""

from contextlib import redirect_stdout
from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
from pathlib import Path
from unittest import TestCase, main
from unittest.mock import patch
import json

spec = spec_from_file_location("local_http_smoke", Path(__file__).resolve().parents[2] / "scripts" / "smoke-local-http.py")
smoke = module_from_spec(spec)
spec.loader.exec_module(smoke)


class LocalSmokeTests(TestCase):
    def test_remote_origins_and_nonlocal_paths_are_rejected_before_any_request(self):
        for origin in ("https://live.example.com", "http://127.0.0.1:8787", "http://localhost:8787@live.example.com", "http://localhost:8787/"):
            with self.subTest(origin=origin), self.assertRaises(smoke.SmokeError):
                smoke.Client(origin)
        client = smoke.Client("http://localhost:8787")
        with patch.object(client.opener, "open") as opening:
            for path in ("//live.example.com", "https://live.example.com", "/api/../account", "/api/session?secret=x", "/api\\session"):
                with self.subTest(path=path), self.assertRaises(smoke.SmokeError):
                    client.call(path)
            opening.assert_not_called()

    def test_redirects_are_never_followed(self):
        with self.assertRaisesRegex(smoke.SmokeError, "redirect_refused"):
            smoke.NoRedirects().redirect_request(None, None, 302, "Found", {}, "https://live.example.com")

    def test_non_synthetic_mode_stops_before_any_mutation(self):
        mutations = []

        def response(client, path, method="GET", body=None, **options):
            if method != "GET":
                mutations.append(path)
                raise AssertionError("mutation_before_synthetic_guard")
            if path == "/":
                return 200, {"content-type": "text/html", "referrer-policy": "no-referrer",
                             "content-security-policy": "script-src 'self'; frame-ancestors 'none'"}, b"<html><body>Local preview</body></html>"
            if path in ("/app.js", "/styles.css"):
                return 200, {}, b"x" * 101
            if path == "/api/not-a-route":
                return 404, {}, b"{}"
            if path == "/api/config":
                return 200, {}, b'{"mode":"production","syntheticOnly":false,"salesEnabled":true}'
            raise AssertionError("unexpected_fixture_path")

        output = StringIO()
        with patch.object(smoke.Client, "call", response), redirect_stdout(output):
            self.assertEqual(smoke.main(), 1)
        self.assertEqual(mutations, [])
        self.assertEqual(json.loads(output.getvalue())["stage"], "configuration")

    def test_failure_reports_do_not_print_private_exception_text(self):
        output = StringIO()
        with patch.object(smoke.Client, "call", side_effect=RuntimeError("private-cookie-and-family-content")), redirect_stdout(output):
            self.assertEqual(smoke.main(), 1)
        self.assertEqual(json.loads(output.getvalue()), {"status": "failed", "stage": "configuration", "code": "local_http_check_failed", "checks_completed": 0})


if __name__ == "__main__":
    main()

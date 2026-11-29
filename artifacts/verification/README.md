# Verification evidence

[local-http-flow.json](local-http-flow.json) records 76 passing HTTP assertions against two actual local Workers with current disposable D1, R2, and native Workflow bindings. The run used invented family details, a synthetic payment, deterministic text, and the explicitly synthetic MP3 fixture. The report contains assertion names and results, without email addresses, order identifiers, cookies, or sharing tokens.

The checks covered static HTML, JavaScript and CSS delivery; response security policy; synthetic checkout and its scoped return; the adult authority step; helper permissions and revocation; CSRF and Origin rejection; draft version conflicts; idempotent submission; complete package publication; private PDF and MP3 access; MP3 range requests; separate viewer redemption; and immediate revocation of an existing viewer session.

## Hosted validation

[Implementation commit b40234d](https://github.com/mayc2/santa-family-package/commit/b40234dc14d79858c8764c06ee44c70715fcc669) passed the [hosted validation run](https://github.com/mayc2/santa-family-package/actions/runs/46204408093) on 29 November 2026. The committed HTTP orchestrator ran successfully without the earlier environment-only workaround and completed all 76 assertions. The same job passed 337 application tests, 25 Python workflow/release tests, generated-type and TypeScript checks, repository validation, and both Worker dry builds.

This is synthetic HTTP/runtime evidence. It does not establish graphical browser, screen-reader, real provider, production configuration, or release acceptance.

## Repeat the HTTP checks

Install the pinned project dependencies with `npm ci`, then run:

```sh
python3 scripts/run-local-http-smoke.py
```

The runner builds the two UI bundles, applies current migrations to a new temporary local database, starts the two Workers, runs the checks, and stops its processes. It requires the normal local Wrangler runtime and unused ports 8787, 8788, 9229 and 9230. It does not deploy or configure remote resources. Existing local development data is not reused.

For two Workers already running with fresh disposable state on `http://localhost:8787` and `http://localhost:8788`, use:

```sh
python3 scripts/smoke-local-http.py
```

The checker accepts only these exact local origins, refuses redirects, and verifies synthetic mode before any data mutation. A successful run replaces the sanitized HTTP evidence file. Neither command is a browser test.

## Verification limits

Browser rendering, responsive behavior, keyboard and screen-reader behavior, actual audio transcripts, and the browser network inventory remain unverified. No graphical browser pass or screenshot review is recorded. The pending desktop/mobile checks must use synthetic fixtures and sanitized evidence, and manual accessibility and real voice quality remain separate requirements.

The earlier local HTTP run needed a temporary environment-only workaround for Wrangler's blocked network-interface enumeration. That workaround is not in the repository. The published hosted validation subsequently exercised the normal committed runner successfully. The reusable checker also has no-network guard tests in [test_local_smoke.py](../../tests/release/test_local_smoke.py).

PDF output was separately rendered with Poppler and visually inspected for an ordinary synthetic name and the maximum supported name length. That inspection covered the letter and certificate templates, not the browser interface or real generated voice quality.

Live payment, email, text and speech integrations, real mailbox verification, provider delivery, real child data, production routing and production telemetry were not exercised by this local run. Their configured approval and deployment gates remain separate.

## Independent service monitor

[monitor.py](../../scripts/monitor.py) checks both public health endpoints and the adult service's authenticated maintenance heartbeat. [monitor.yml](../../.github/workflows/monitor.yml) is disabled until the repository variable `MONITOR_ENABLED` is exactly `true`. No origins or credentials are supplied by default.

Configure distinct HTTPS origins in `MONITOR_ADULT_ORIGIN` and `MONITOR_VIEWER_ORIGIN`, an explicit heartbeat freshness limit of 60–3600 seconds in `MONITOR_MAX_AGE_SECONDS`, and the dedicated 64-character hexadecimal `MONITOR_TOKEN` secret. The token must match the private read-only monitor credential in the adult Worker. It is sent only to `/api/monitor/heartbeat`; public health requests carry no credential. The heartbeat must report `outcome: complete` with a valid, non-future, fresh `lastCompletedAt` timestamp.

Each request has a 15-second timeout and an 8 KiB response limit. Redirects and automatic retries are refused, and failures print closed diagnostic codes rather than URLs, headers, or response bodies. [test_monitor.py](../../tests/release/test_monitor.py) checks these boundaries with local fixtures and no network calls.

The workflow can be started manually or scheduled every 15 minutes once enabled. Repository scheduling is a monitoring aid, not a guaranteed alert-delivery or response-time service. An operational alert destination and production verification are still required before launch.

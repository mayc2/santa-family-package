# Development and verification

## Runtime and local setup

The lockfile and `.nvmrc` pin the supported Node.js toolchain. The adult Worker owns D1, private R2, a native fulfillment Workflow and a scheduled supervisor. The viewer Worker receives only a named `PresentationGateway` service binding. Each serves its own self-hosted HTML, CSS and bundled TypeScript. The small interface uses browser APIs directly; a React runtime is unnecessary for the current single-offer flow.

```bash
npm ci --no-audit --no-fund
npm run build:ui
npm run db:migrate:local
npm run dev
```

Start `npm run dev:viewer` in another terminal. The configured origins are `http://localhost:8787` and `http://localhost:8788`. Synthetic mode accepts only loopback or reserved invalid origins and cannot configure a real payment, generation or email provider. Its public fixture keys are explicitly refused in deployed modes. All migrations are required before local use.

Fixture checkout demonstrates a new-order grant without a real card. The default synthetic email transport does not expose OTPs. Automated identity tests inject a capture transport entirely inside the test process. Production data must never be used to improve a fixture or screenshot.

The reusable smoke test builds and starts both Workers with fresh temporary D1/R2 state:

```bash
python3 scripts/run-local-http-smoke.py
```

`scripts/smoke-local-http.py` instead exercises two already-running synthetic Workers. It refuses remote origins and verifies actual HTTP responses, private files, native Workflow completion and viewer revocation. The sanitized [recorded local run](../artifacts/verification/local-http-flow.json) contains 76 assertions. That run required an environment-only loopback workaround for restricted OS interface enumeration; the committed orchestrator has no such workaround. Graphical browser acquisition was unavailable, so this evidence does not claim visual, mobile, screen-reader or browser-storage success.

## Validation commands

```bash
npm run build:ui
npm run types:check
npm run typecheck
npm test
npm run build:check
python3 -m unittest discover -s tests/release
python3 scripts/validate_project.py
```

The UI has a separate DOM TypeScript configuration. Server code uses generated native Worker types. `types:check` rejects stale generated interfaces; `build:check` bundles both Workers without deploying. The Python validator checks tracked files in a checkout, or source files in an export. Runtime state is omitted only in export mode; accidentally tracked credential or runtime files still fail. Markdown links and Office ZIP/XML integrity are checked. Rendering, recalculation, legal review and a complete secret scan remain separate concerns.

## Test layers

| Layer | What it establishes |
| --- | --- |
| Domain and configuration | Closed schemas, deadline classification, deployment modes, isolated bindings and policy gates |
| Native D1 | Guarded transitions, payment replay, immutable revisions, cost/concurrency limits, claims, credits, refunds, deletion and restoration fences |
| Identity and API | Single-use OTP, shared rate budgets, scoped grants, CSRF/origin checks, encrypted contacts, authority before child input and authenticated rights requests |
| Provider contracts | Real adapter serialization, signature validation, finite timeouts, exact historical offer checks, and known/unknown outcomes using injected responses |
| Rendering and storage | Real PDFs with embedded glyphs, bounded MP3 validation, immutable object records, checksums and complete manifests |
| Native Workflow | Maximum-family production, reference-only durable step results, replay without repeated paid generation, terminal rejection and deadline enforcement |
| Operations | Independent deadlines, external-credit hints, bounded reconciliation/restarts, duplicate financial effects, notification states, deletion races, report and cost-journal consistency |
| Delivery verification | Proactive/requested race, probe cooldown, immutable repair, unaffordable repair refund, uncertain storage and exclusion of normal expiry/erasure |
| HTTP smoke | Real two-origin API/file flow, scope isolation, headers, byte ranges, template preview behavior and revocation |
| Release and monitoring | Exact-commit evidence checks, missing/stale/failed evidence, bounded independent health probes and credential isolation |

Runtime setup rejects unintended global `fetch` calls, including failures swallowed by application code. Named local service bindings and explicitly injected provider fixtures are tested separately. This is an application test boundary, not a sandbox claim about arbitrary future socket or binding additions. Native Workflow tests use the supported [Cloudflare test APIs](https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/).

New durable effects require meaningful failure/replay tests. New sensitive fields require synthetic sentinel checks at their authorization, logging and provider boundaries. Actual staging tests must inspect the external account behavior that fixtures cannot establish. The [acceptance map](implementation-status.md) identifies those remaining requirements.

## Continuous integration and deployment

[Validation](../.github/workflows/validate.yml) runs on pull requests, `main` pushes, manual dispatch and reusable workflow calls. It installs locked dependencies, validates documentation and release gates, checks types, executes tests, dry-builds both Workers and runs the isolated two-Worker HTTP smoke. Action versions are pinned to full commit SHAs, checkout credentials are not persisted, permissions are read-only and execution is time-bounded.

This job has no live provider credentials and performs no cloud deployment. Required-check enforcement is a repository setting; a workflow file alone does not prevent a direct push or merge. Dependency proposals pass through the same checks. Node type major upgrades are held for explicit runtime review.

[Deployment](../.github/workflows/deploy.yml) is separately dispatched from `main`, requires successful validation and private evidence for the exact commit, and targets a named GitHub environment. Actual protection rules, secrets, account/resource isolation and provider settings must exist and be verified before dispatch. See [Deployment and monitoring](deployment.md).

## Observability

Application spans use the native Workers API. Closed event schemas permit known service/route templates, method, response status, bounded duration, outcome/error codes, stage and approved opaque correlation hashes. They do not accept request objects, raw URLs or identifiers, child content, email, payment details, headers, tokens or raw exception messages. Tracer/export failures cannot repeat a business operation or turn success into failure.

The application instruments requests, fulfillment stages, dispatch, delivery verification and scheduled operations. Workflow step inputs/results contain references and bounded counts. Child text and generated content stay in private D1/R2 records. Sampled diagnostics never authorize a payment, readiness transition or refund; durable records provide those facts.

Public inbound baggage and tracestate are not copied. The propagation helper creates only a W3C `traceparent` for exact approved HTTPS destinations from server-created context. Native platform propagation has [documented limitations](https://developers.cloudflare.com/workers/observability/traces/known-limitations/); full cross-provider trace continuity is not asserted.

Local native logs/traces sample at 10%, disable invocation logs and enable query-string redaction. [Native OpenTelemetry export](https://developers.cloudflare.com/workers/observability/opentelemetry-export/) supports logs/traces; no destination has been configured by this implementation. Exact metrics, cash and outstanding obligations come from ledger-backed reports.

Cloudflare-created spans and subrequest metadata are outside the application's own allowlist. A deployed synthetic capture review must inspect URLs, object keys, Workflow state, provider metadata, retention and account access before processing real family information or exporting telemetry. Local wrapper tests cannot prove universal platform redaction. The [independent monitor](../scripts/monitor.py) checks fresh completed maintenance without relying on sampled traces.

## Evidence boundaries

The implementation and local tests are reviewable source evidence. They do not establish provider quality, live processing terms, actual mailbox/OTP delivery, merchant economics, measured peak capacity, legal compliance or a successful restore from a real backup. Browser/accessibility QA remains unexecuted because the environment lacked an available browser. Failures and blocked checks remain explicit in the [status map](implementation-status.md); they cannot be relabeled as release passes.

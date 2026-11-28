# Development and verification

The repository contains a local foundation for the adult API and isolated viewer Worker. The only implemented HTTP route is `GET /health`, with equivalent body-free `HEAD` behavior. Other paths and methods return a generic `404`. The runtime contracts in [Workflows](workflows.md) describe later implementation milestones.

## Toolchain

Use the exact Node.js version in [`.nvmrc`](../.nvmrc) and the npm version declared in [`package.json`](../package.json). Direct development dependencies are pinned; [`package-lock.json`](../package-lock.json) records the full installation. A Python 3 interpreter runs the dependency-free documentation validator.

Install dependencies with:

```sh
npm ci --no-audit --no-fund
```

Dependency installation needs access to the package registry. Runtime fixtures use synthetic requests and reject outbound application HTTP calls. They do not require provider credentials, a Cloudflare account, or purchased domains.

## Local commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the adult API locally on port 8787 |
| `npm run dev:viewer` | Start the viewer locally on port 8788 |
| `npm run types` | Regenerate both Worker environment declarations and runtime types from the pinned Wrangler configuration |
| `npm run types:check` | Fail if the committed generated types no longer match either Worker configuration |
| `npm run typecheck` | Type-check application source, tests, and test configuration |
| `npm test` | Run the domain, telemetry, configuration, and real Workers-runtime tests |
| `npm run test:watch` | Run the same test projects interactively |
| `npm run build:check` | Bundle both Workers through Wrangler's dry-run command without deploying |
| `python3 scripts/validate_project.py` | Check local documentation links, Office packages, and excluded operational-file paths |

The local health responses are `{"status":"ok","service":"adult-api"}` and `{"status":"ok","service":"viewer"}`. Neither route creates a session, accepts a purchase, or fulfills a package. All current responses prohibit caching and cross-origin credential access, suppress referrer disclosure, and contain no reflected request content.

Generated type files are committed. After changing a binding, compatibility setting, or Wrangler version, regenerate them and include the resulting changes with the source update. Build output and local provider state remain ignored.

## Test boundaries

| Project | Evidence provided |
| --- | --- |
| `adult-runtime` | Runs the configured adult entrypoint inside the Workers test runtime; checks health, HEAD, generic errors, response headers, and unavailable application routes |
| `viewer-runtime` | Runs the separately configured viewer entrypoint through the same contract checks and verifies its own service identity |
| `unit` | Exercises deterministic domain decisions, captured telemetry helpers, and configuration isolation |

The runtime setup replaces global `fetch` with a rejecting fixture and fails a test if an outbound call is attempted, including a call whose error is caught by application code. Requests through `exports.default.fetch()` dispatch directly to the local Worker. This boundary does not claim to sandbox future socket APIs or service bindings; adding either requires explicit local fixtures and corresponding isolation tests. See Cloudflare's [test APIs](https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/) and [testing configuration](https://developers.cloudflare.com/workers/testing/vitest-integration/configuration/).

Configuration checks keep adult and viewer identities separate, disable public Worker and preview URLs, and reject live routes, account identifiers, resource bindings, scheduled triggers, and environment overrides at this foundation stage. The configuration files use the JSON subset of JSONC so the boundary tests can parse them without another dependency. Introducing a required binding is a deliberate milestone change with reviewed synthetic fixtures and an updated test boundary.

The documentation validator checks tracked files in a checkout and files in an exported source directory. It validates inline/reference Markdown destinations and ordinary heading/custom anchors, XML and ZIP integrity for `.docx`/`.xlsx`, cached spreadsheet error cells, and excluded credential/operational file paths. It does not fetch external links, recalculate spreadsheet formulas, certify document rendering, or replace a secret/content review.

## Continuous integration

The [validation workflow](../.github/workflows/validate.yml) runs on pull requests, pushes to `main`, and manual dispatch. A read-only job validates documentation, installs the lockfile, checks generated Worker types, type-checks, runs tests, and dry-builds both entrypoints. Actions are pinned to full commit SHAs; checkout credentials are not persisted. Superseded runs are cancelled and each job has a bounded timeout.

The workflow contains no deployment step, production credentials, cloud-resource provisioning, provider generation, payment operation, or outbound mail. Dependency downloads and local toolchain execution are separate from application fixture calls. Successful CI verifies the implemented foundation; it does not mark the unimplemented [acceptance criteria](acceptance-criteria.md) as passed.

### Feature completion rule

Each implementation task includes tests for its material success, failure, authorization, and retry boundaries before it is complete. A new durable side effect requires a crash/replay test. A new sensitive field requires a synthetic-sentinel check at its logging and provider boundaries. A new external integration requires a deterministic fixture before approved-account contract tests are enabled. A new browser flow adds accessibility and cross-family access checks appropriate to that flow.

The [pull-request template](../.github/pull_request_template.md) records the relevant acceptance IDs, evidence, telemetry changes, and remaining limitations. Required-check enforcement is a repository settings control; the workflow file by itself does not prevent a direct push or merge. Staging deployment and protected production release are separate backlog work.

Dependency update configuration opens monthly grouped update proposals for development packages and GitHub Actions. The same validation runs on those proposals; major version changes remain separately reviewable.

## Observability boundary

Application telemetry uses the native Workers tracing interface and bounded event fields. Unit tests capture the application's tracer and log sink, exercise exception behavior and synthetic secret sentinels, and verify the application's field restrictions. Native logs and traces are explicitly configured with sampling; invocation logs are disabled and the query-string redaction setting is enabled.

The request helper creates one fixed-name span and one structured completion event. Its allowlist accepts known service names, route patterns, HTTP methods, response status, bounded duration, and closed outcome/error codes. It does not accept a request object, body, URL, email, name, order identifier, arbitrary attribute, or raw exception. Valid native trace/span IDs can correlate the event to its trace. A failing tracer or log sink cannot repeat the operation or change a successful response.

The propagation helper creates only a W3C `traceparent` header for an exact approved HTTPS origin, using server-created span context. It does not copy incoming public headers, baggage, or tracestate, and makes no network request. Cross-service propagation is not yet exercised by an actual provider or fulfillment workflow. Native tracing currently has [propagation limitations](https://developers.cloudflare.com/workers/observability/traces/known-limitations/); no end-to-end trace continuity is assumed.

The synthetic configurations sample logs and traces at 10%. This is a configurable diagnostic setting, not a financial count or a guarantee that an error will have a trace. Payment, readiness, refund obligations, and exact reporting totals come from durable application records. The [timing classifier](../src/domain/delivery-window.ts) intentionally has no telemetry dependency. Native [OpenTelemetry export](https://developers.cloudflare.com/workers/observability/opentelemetry-export/) supports logs and traces; it does not export Worker infrastructure or custom metrics. No export destination or hosted monitoring account is configured in this foundation.

Cloudflare-created root spans and automatic subrequest spans can include metadata such as URLs, object keys, and provider attributes. They are outside the application's own field allowlist. Before processing real family information or enabling an export destination, a deployed synthetic capture review must inspect the full logs/spans, establish retention and access settings, and prevent sensitive fields from reaching an unapproved destination. Local wrapper tests are not evidence that every platform-generated field is redacted. See the [privacy and security requirements](privacy-and-security.md) and Cloudflare's [Workers traces documentation](https://developers.cloudflare.com/workers/observability/traces/).

## Next implementation work

The [backlog](backlog.md) orders the remaining work. The first end-to-end product slice needs durable orders and revisions, local payment and generation adapters, complete artifact manifests, independent deadline verification, and reconciled synthetic refunds. Paid providers, deployment settings, and production traffic remain behind their measured provider, privacy, operational, and release gates.

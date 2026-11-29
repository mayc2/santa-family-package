# Deployment and monitoring

## Current state

Committed configurations run synthetic local services. No production account, resource, domain, secret, live provider request, paid customer transaction or external telemetry destination was created by the implementation. Deployment files are executable gates for a later reviewed environment; they are not evidence that it exists.

## Workflow boundaries

| Workflow | Trigger and effect |
| --- | --- |
| [Validate project](../.github/workflows/validate.yml) | Pull request, main push or manual execution; source/tests and dry bundles only |
| [Check release evidence](../.github/workflows/release-readiness.yml) | Manual; validates private evidence/configuration, makes no deployment |
| [Deploy reviewed release](../.github/workflows/deploy.yml) | Manual from main; successful validation, exact-commit evidence and selected environment precede remote migrations and Worker deployment |
| [Monitor service](../.github/workflows/monitor.yml) | Disabled unless configured; independent public health and protected maintenance checks |

Required status checks, main-branch rules, environment reviewers, scoped tokens and who can dispatch releases are repository/account controls. They must be configured and verified separately. No workflow file can establish those settings. The deployment workflow expects the D1/R2/Workflow resources and provider secrets to exist. Wrangler may attach the exact reviewed custom domains; their ownership and zones must be approved beforehand.

## Private environment configuration

GitHub environment secrets `SANTA_ADULT_CONFIG` and `SANTA_VIEWER_CONFIG` contain strict Wrangler JSON, not customer data. Each names the explicit account and isolated resources. Origins are distinct HTTPS origins, public Worker/preview URLs are disabled, telemetry redacts query strings, invocation logs are disabled, and assets use the repository's known build directories.

Only `APP_MODE`, `ADULT_ORIGIN`, `VIEWER_ORIGIN` and explicit adult `LIVE_SALES_ENABLED` belong in ordinary `vars`. Deployment requires `LIVE_SALES_ENABLED=false` for both staging and production, and exact custom-domain routes matching the two approved origins. Other settings use Worker secrets so CLI configuration output cannot print them. The viewer has only its asset and named `PresentationGateway` bindings; it has no D1/R2/payment/mail/generation authority. The adult has `ORDER_DB`, `PACKAGE_ASSETS`, `FULFILLMENT`, its assets and the minute-based supervisor. Staging names end in `-staging`; production names end in `-production`. Physical account/resource isolation still requires actual review, not just a matching name.

`SANTA_RELEASE_EVIDENCE` identifies schema version, target, exact application commit, a current review timestamp, approval records, canonical SHA-256 digests of both complete configurations, and opaque private evidence/reviewer references. Those digests bind the reviewed account, resource IDs, names, bindings and routes to the exact configuration used. Staging requires account, finite synthetic-test budget, resource-isolation and test-provider approval. Production requires all eight release gates and 35 passed staging acceptance records for the exact commit, plus verified repository protection and independent monitoring. Missing, stale, duplicated, failed, blocked or local-only records fail validation. The validator checks evidence consistency; it cannot certify the truth of a review.

The deployment credential is `CLOUDFLARE_API_TOKEN`, scoped to the approved account/resources and deployment operations. The workflow builds, then performs a read-only D1 check before migrations: an existing production database must show sales paused; a fresh approved database must have neither order nor admission tables. A partial or uncertain state blocks the change. It then applies remote migrations and deploys adult and viewer entrypoints. Post-deployment checks require the exact two health identities, disabled checkout, and the expected anonymous denial through the named viewer service binding. Upload success alone is not release verification. Live sales activation is a separate reviewed platform configuration change after cutover: set the live feature flag only after acceptance is complete, then resume D1 admission through the audited operator endpoint. New deployments deliberately disable the feature flag again until verified. Temporary configuration has restrictive file permissions and is removed after execution. Credentials and private config files are excluded from the repository.

### Worker secrets and controls

| Purpose | Required private settings or durable configuration |
| --- | --- |
| Identity and contact vault | Independent random `IDENTITY_PEPPER`, `IDENTITY_POLICY`, contact encryption key/version and reviewed previous-key rotation map |
| Offer and admission | Versioned `OFFER_POLICY`, exact price/amount/version, retained historical Stripe offers, shared `CHECKOUT_POLICY`, D1 admission/provider limits |
| Child authority | Approved `AUTHORITY_POLICY` tied to actual selling markets, disclosures and evidence method |
| Release | `RELEASE_GATES`; staging-only checkout approval flags when approved synthetic test payments are needed |
| Payment | Explicit Stripe mode, API/webhook secrets, approved price and payment configuration |
| Text and speech | Approved AWS region/model/project/voice, scoped credentials, explicit upper-bound costs and provider approval version |
| Transactional email | Approved sender, Resend credentials/webhook secret, tracking disabled and bounded cost configuration |
| Operations | `OPERATIONS_POLICY`, `DELIVERY_PROBE_POLICY`, durable capacity reservations, concurrency limits and refund/restart budgets |
| Operator | Approved `OPERATOR_AUTH_CONFIG` with issuer, audience, JWKS, subjects/clients, scope, MFA assurance and short freshness bounds |
| Independent monitor | Separate random `MONITOR_TOKEN`, accepted only by the read-only heartbeat endpoint |

Names and schemas are defined in [runtime configuration](../src/runtime-config.ts), [adult services](../src/worker-api/services.ts), [provider documentation](../src/providers/README.md), [operator verification](../src/identity/operator-oidc.ts) and [operations types](../src/operations/types.ts). Example fixture costs and limits are synthetic test inputs, not suggested live thresholds.

The operator verifier uses a configured signed access-token profile. It checks trusted keys, algorithm, issuer/audience, allowed subject/client, scope, assurance level, explicit MFA, recent authentication and short token lifetime. Missing configuration or unverifiable claims deny access. This code does not create an identity-provider tenant or prove its MFA policy. Customer sessions never become operator credentials.

## Operator reports and controls

Authenticated operator routes provide UTC reports, maintenance state and aggregated exceptions. `GET /api/operator/admission` returns the current version and configured quotas. A same-origin `POST` can pause/resume new sales using that version and an idempotent action/evidence reference. The transition and audit are atomic. It does not change existing order obligations or quotas.

`POST /api/operator/costs` imports integer USD-minor-unit evidence for processor fees, infrastructure, acquisition or other cost. Conflicting entry reuse is rejected. Completion attestation covers the current category count/total; a later entry makes it unreconciled again. An explicit zero is different from an absent entry. Reports calculate a conditional cash contribution only when inputs permit it; unfinished entitlements, uncertain provider costs, pending credits and other limitations remain visible. Cash contribution is not earned revenue or profit.

These routes require the separate operator assertion header and same-origin mutation checks. They do not place operator tokens in URLs, browser storage or ordinary customer cookies. Public APIs never accept a client-supplied refund verdict or claimed delivery failure as evidence.

## Independent monitoring

Configure repository variables `MONITOR_ENABLED=true`, exact `MONITOR_ADULT_ORIGIN` and `MONITOR_VIEWER_ORIGIN`, and an explicitly reviewed `MONITOR_MAX_AGE_SECONDS`. Set the matching private `MONITOR_TOKEN` in GitHub and the adult Worker. The script validates HTTPS origins, rejects redirects, bounds response size/time, and never sends the credential on public/viewer requests.

Both `/health` routes must respond with the expected service identity. The adult `/api/monitor/heartbeat` returns only the last successful complete maintenance timestamp and outcome. An in-progress, failed, frozen or skipped pass cannot fabricate a fresh success. The endpoint remains available during a traffic freeze and grants no order, report or mutation access.

The workflow runs every 15 minutes when enabled. GitHub scheduling and workflow notifications are not a guaranteed real-time paging service. Alert receipt, escalation ownership and timing must be rehearsed; a stricter response target needs an independently configured monitoring service that can run the same check. No third-party alert message is sent merely by adding this workflow.

## Freeze, restoration and rollback

Pause new sales before a planned change. For restore/incident work, persist the external R2 control object `control/traffic-freeze.json` as well as any environment freeze flag. Existing Workflow instances and request paths consult this control outside the D1 restore boundary. Freeze does not revoke an already accepted external network request: active/unknown work must drain or reconcile before restoring D1.

The restore procedure requires provider-wide financial completeness, including payments absent from an older backup; latest external deletion manifests; global session/OTP/capability invalidation; and verified reconciliation before traffic reopens. The default runtime recovery port deliberately returns incomplete until that external proof is available. A restored database cannot prove its own completeness. Missing proof is a blocker, not permission to repeat money or revive content.

Worker-code rollback and data rollback are different actions. A last-known-good compatible Worker can be redeployed after review. Schema rollback requires a tested recovery plan; the workflow does not automatically reverse migrations. A staging rehearsal must demonstrate schema compatibility, lost-response reconciliation, frozen restore and no revived erased data before production use.

## Release evidence still required

Actual entity/market and provider decisions, enabled account controls, trusted client-IP handling, browser and accessibility behavior, privacy/storage/network inventory, complete native telemetry capture, creative/voice quality, measured quota/cost/latency, refund/dispute behavior, external-money restoration, alert delivery, and a finite pilot budget remain mandatory. The [status map](implementation-status.md) identifies each requirement's local evidence and unexecuted deployment evidence.

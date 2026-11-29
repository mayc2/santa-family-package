# Santa Family Package

A digital holiday service in early development, combining prepaid family personalization, private presentation, and automated recovery for verified delivery failures.

The project explores a small seasonal product with bounded production costs, minimal infrastructure, adult-managed access, and explicit safeguards for children's information.

**Status:** the application runs locally with separate adult and viewer Workers, durable orders, payment and generation adapters, native fulfillment Workflows, private file delivery, automatic failure recovery, retention controls, operator reports, and automated validation. Synthetic end-to-end verification is implemented. Production release remains blocked on actual account configuration, provider and legal review, browser/accessibility checks, measured capacity, and release evidence. See the [implementation status and evidence map](docs/implementation-status.md). Research baseline: **28 November 2026**.

## Product

An adult purchases one family package, completes or shares a Santa's Helper checklist, and receives a private presentation with downloadable letters, certificates, and short audio messages.

| Requirement | Behavior |
| --- | --- |
| Payment before personalization | Payment creates a durable family entitlement. Personalized production starts after valid submission. |
| Unfinished checklist | Remains paid and resumable. Inactivity creates no production deadline or automatic refund. |
| Adult-managed setup | Purchaser email is sufficient at checkout. A grandparent can delegate setup without knowing a child's email. |
| Children's access | No child accounts, passwords, email addresses, chats, or uploads. Presentation access is private and read-only. |
| Delivery | All promised assets must be validated and accessible before a package becomes ready. |
| Recovery | Proactive monitoring and authenticated support requests use the same deterministic verifier. |

The proposed commercial baseline is **$9.99 for up to four children**, with one correction round and 90-day access to completed files. The proposed outer production deadline is 30 minutes after valid submission. These are planning defaults; customer commitments depend on measured performance, market-specific terms, and release approval.

## Documentation

| Document | Contents |
| --- | --- |
| [Product requirements](docs/product.md) | Offer, checklist, adult delegation, presentation, accessibility, and scope |
| [Architecture](docs/architecture.md) | Runtime boundaries, providers, durable fulfillment, hosting decisions, and failure handling |
| [Data and API contracts](docs/data-and-api.md) | Records, state axes, invariants, authorization, and service boundaries |
| [Operations](docs/operations.md) | Delivery verification, refunds, reconciliation, reporting, budgets, and recovery |
| [Privacy and security](docs/privacy-and-security.md) | Threat controls, children’s data, essential storage, vendors, retention, and launch evidence |
| [Economics](docs/economics.md) | Assumptions, cohort contribution, acquisition limits, and seasonal overhead |
| [Implementation plan](docs/implementation-plan.md) | Dependency-ordered milestones, proposed code organization, and validation gates |
| [Task backlog](docs/backlog.md) | Ordered implementation tasks, dependencies, acceptance checks, and issue tracking |
| [Runtime workflows](docs/workflows.md) | Triggers, durable state, idempotency, recovery, and the first synthetic end-to-end slice |
| [Development and verification](docs/development.md) | Local setup, native Worker tests, telemetry boundaries, CI, and contribution evidence |
| [Implementation status](docs/implementation-status.md) | Task completion, local evidence, and outstanding release acceptance |
| [Deployment and monitoring](docs/deployment.md) | Private configuration, guarded workflows, operator access, monitoring, and rollback prerequisites |
| [Acceptance criteria](docs/acceptance-criteria.md) | Release checks for payments, privacy, production, recovery, and costs |
| [Decision record](docs/decisions.md) | Fixed requirements, proposed defaults, alternatives, and unresolved decisions |
| [Sources](docs/sources.md) | Official documentation, pricing references, and regulatory guidance |

### Downloads

- [Requirements and design document](artifacts/Santa_Requirements_Design.docx)
- [Editable cost model](artifacts/Santa_Cost_Model.xlsx)

Markdown is the working documentation format. The downloads are dated reference editions. Changes to contracts or financial assumptions must be reconciled across both forms before a new documentation release.

## Technical baseline

| Layer | Implementation |
| --- | --- |
| Application | TypeScript on Cloudflare Workers, with small self-hosted browser bundles |
| Durable records | D1 with guarded transitions, inbox/outbox records, and reconciliation |
| Files | Private R2 objects served through authorized access |
| Production | Cloudflare Workflows with bounded provider calls |
| Payments | Stripe hosted Checkout |
| Adult email | Resend transactional email, with open/click tracking disabled |
| Text and speech | Bounded AWS Bedrock text and Polly speech adapters; exact model/voice require provider and quality approval |
| Identity | Adult email OTP and separately scoped helper/viewer capabilities |
| Observability | Redacted logs, bounded metrics, and optional OpenTelemetry export |

The financial ledger determines delivery and refund obligations. Sampled telemetry supports diagnosis and does not authorize a refund. External provider calls require bounded retries and reconciliation; the design does not assume exactly-once execution across services.

Vendor facts and current pricing are linked in [Sources](docs/sources.md). The source implements this stack locally. Actual provider behavior, accounts, regional processing, and deployment remain subject to verification.

## Implemented behavior

- Hosted-checkout and verified-webhook contracts create one paid entitlement. Incomplete personalization remains resumable; an order has no production deadline until submission.
- Purchasers use adult email OTP. Checkout grants, helpers, presentation viewers, and operators have different authority. Separate guardian-authority evidence precedes child input; the approved method is selected by the actual market policy.
- Immutable revisions and durable inbox/outbox records recover from retries and lost dispatch. Native Workflows generate and verify each child's letter, certificate, and audio before publication.
- Provider attempts have shared concurrency and permanent spending limits. Unknown outcomes remain unknown until reconciled; permanent rejections cannot purchase repeated attempts.
- Scheduled checks and authenticated help share delivery verification. Missing or changed artifacts can trigger a bounded repair or one guarded refund obligation. Expiry, user erasure, and unfinished checklists do not manufacture delivery-failure refunds.
- Retention uses external deletion manifests and generation fences. Restore remains frozen until external financial completeness and deletion replay can be proven.
- Daily reports distinguish collected cash, completed refunds, unresolved credits, outstanding entitlements, known production costs, and unpriced upper bounds. An audited cost journal records fees, infrastructure, acquisition and other costs. Missing inputs remain visible; reported contribution is conditional and is not profit.
- Application telemetry uses closed fields and native OpenTelemetry-compatible spans. Durable records determine money and delivery, independently of sampled traces.

The local text is an explicit fixture, and local audio is a synthetic tone. These fixtures exercise file and delivery behavior; they do not demonstrate a production Santa voice, creative quality, or current provider pricing.

## Local development

Use the pinned Node.js version in [.nvmrc](.nvmrc):

```bash
npm ci --no-audit --no-fund
npm run build:ui
npm run db:migrate:local
npm run dev
```

In a second terminal, run `npm run dev:viewer`. The adult interface is at `http://localhost:8787`; private presentations use `http://localhost:8788`. Local fixture checkout requires no real payment or email account. OTP transport is injected in automated tests; the default synthetic runtime does not expose codes in HTTP responses or logs.

The complete local HTTP smoke creates fresh temporary state and starts both Workers:

```bash
python3 scripts/run-local-http-smoke.py
```

Use `scripts/smoke-local-http.py` when both synthetic local Workers are already running. It refuses remote origins, checks the actual APIs and assets, and writes a sanitized result. Graphical browser testing is a separate requirement.

## Validation and release

```bash
npm run build:ui
npm run types:check
npm run typecheck
npm test
npm run build:check
python3 -m unittest discover -s tests/release
python3 scripts/validate_project.py
```

The [validation workflow](.github/workflows/validate.yml) runs on pull requests and pushes to `main`. Tests cover native Workers, D1, R2 and Workflows, deterministic external contracts, financial and authorization races, provider failures, rendering, telemetry and release gates. Application tests reject unintended outbound provider requests. Dry builds perform no deployment.

The [release evidence workflow](.github/workflows/release-readiness.yml) checks private evidence without deploying. The [deployment workflow](.github/workflows/deploy.yml) is manual, runs validation first, and requires exact-commit evidence, explicit environment configuration, and a scoped Cloudflare credential. No environment, account, secret, domain or real provider operation is activated merely by committing these workflows. Repository protection and environment approvals must be configured and verified separately.

The [monitor workflow](.github/workflows/monitor.yml) is disabled unless explicitly configured. It checks both public health routes and a separate credential-protected maintenance heartbeat. Its token grants no customer or operator authority. Actual alert receipt and schedule behavior require a rehearsal before release.

## Readiness and limitations

- Selling entity, markets, customer terms, child-data authority, retention, transfers, and provider agreements require actual review. Proposed US/English/USD defaults are not completed legal decisions.
- The proposed price, production deadline, and pilot size require measured provider quality, latency, capacity, and cost.
- Source tests and synthetic approvals do not certify a deployed service. Mobile/browser behavior, accessibility, native telemetry capture, real provider contracts, recovery, and alert delivery require observed evidence.
- Production operator access requires a configured approved assertion issuer with recent MFA. Normal customer sessions cannot grant operator rights.
- External payment/dispute ambiguities, statutory requests, subjective complaints, and incidents retain an accountable operator path. Missing evidence blocks automation that would guess a financial or authority outcome.
- Production credentials, customer data, live operating thresholds, purchased domains, and private review records are excluded from this public repository. The repository name does not establish a customer-facing brand or domain.

## Reuse

No reuse license is provided. Permissions supplied by applicable law and GitHub's Terms of Service remain unaffected.

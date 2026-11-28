# Santa Family Package

A design-stage digital holiday service combining prepaid family personalization, private presentation, and automated recovery for verified delivery failures.

The project explores a small seasonal product with bounded production costs, minimal infrastructure, adult-managed access, and explicit safeguards for children's information.

**Status:** requirements and architecture are documented. The application, provider integrations, delivery targets, and production controls remain to be implemented and validated. Research and pricing baseline: **28 November 2026**.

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
| [Acceptance criteria](docs/acceptance-criteria.md) | Release checks for payments, privacy, production, recovery, and costs |
| [Decision record](docs/decisions.md) | Fixed requirements, proposed defaults, alternatives, and unresolved decisions |
| [Sources](docs/sources.md) | Official documentation, pricing references, and regulatory guidance |

### Downloads

- [Requirements and design document](artifacts/Santa_Requirements_Design.docx)
- [Editable cost model](artifacts/Santa_Cost_Model.xlsx)

Markdown is the working documentation format. The downloads are dated reference editions. Changes to contracts or financial assumptions must be reconciled across both forms before a new documentation release.

## Technical baseline

| Layer | Proposed choice |
| --- | --- |
| Application | TypeScript and React on Cloudflare Workers |
| Durable records | D1 with guarded transitions, inbox/outbox records, and reconciliation |
| Files | Private R2 objects served through authorized access |
| Production | Cloudflare Workflows with bounded provider calls |
| Payments | Stripe hosted Checkout |
| Adult email | Resend transactional email, with open/click tracking disabled |
| Text and speech | AWS Nova text candidate and an approved Polly stock voice, subject to provider and quality gates |
| Identity | Adult email OTP and separately scoped helper/viewer capabilities |
| Observability | Redacted logs, bounded metrics, and optional OpenTelemetry export |

The financial ledger determines delivery and refund obligations. Sampled telemetry supports diagnosis and does not authorize a refund. External provider calls require bounded retries and reconciliation; the design does not assume exactly-once execution across services.

Vendor facts and current pricing are linked in [Sources](docs/sources.md). The stack is a proposed maintenance and cost tradeoff, rather than a completed deployment.

## Implementation direction

The [implementation plan](docs/implementation-plan.md) defines the build sequence:

1. Validate the provider, authentication, rendering, and regional data constraints with synthetic data.
2. Establish the order model, payment inbox, paid entitlement, and recoverable checklist.
3. Add durable fulfillment, manifest validation, private delivery, and correction revisions.
4. Implement independent deadline verification, refund reconciliation, and bounded operating controls.
5. Verify privacy behavior, restoration, reporting, and peak-load performance.
6. Run a limited paid pilot after the release gates pass.

No production credentials, customer records, live operating thresholds, or purchased domain names belong in this repository. Examples and tests use synthetic family information. The repository describes a product concept; its public name does not establish a customer-facing brand or domain.

## Readiness and limitations

- The legal entity and initial selling markets remain launch decisions. US, English, and USD are planning assumptions.
- The security and privacy documents define required controls. They do not certify an implementation or establish legal compliance.
- Revenue, acquisition cost, refund rates, and provider usage in the workbook are scenario inputs, not measured results.
- The delivery promise requires benchmarking before publication as a customer guarantee.
- Normal fulfillment and verified-failure refunds are intended to be automated. Disputes, privacy requests, and exceptional incidents retain an operator path.

## Reuse

No reuse license is provided. Permissions supplied by applicable law and GitHub's Terms of Service remain unaffected.

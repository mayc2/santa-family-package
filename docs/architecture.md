# Architecture

Status: proposed design, 28 November 2026. No deployed service, performance benchmark, or production reliability claim is implied.

The architecture keeps the application small while making payment, entitlement, production, and refund decisions durable. The normal flow is automated; exceptional fraud, rights requests, disputes, and unresolved quality issues retain an operator path.

## Component boundaries

| Component | Responsibility |
| --- | --- |
| Adult web application | Storefront, checkout return, checklist, package review, downloads, and help |
| Application Worker | Adult authorization, order commands, provider webhooks, and operator endpoints |
| Viewer Worker | Read-only presentation sessions and authorization for private assets |
| D1 | Orders, policy snapshots, revisions, capabilities, attempts, inbox/outbox, refunds, and report aggregates |
| Workflows | Durable production steps and checkpoints |
| Private R2 | Versioned PDF/MP3 assets, manifests, and minimal deletion-recovery records |
| Scheduled reconciler | Missed dispatch, expired leases, deadlines, notifications, refund reconciliation, and retention |
| Stripe | Hosted payment collection and refund execution |
| Resend | Adult transactional messages |
| AWS Bedrock and Polly | Candidate text generation and approved stock-voice synthesis |
| Observability | Native logs/traces, optional OTLP export, independent uptime/heartbeat monitoring |

```mermaid
flowchart TD
    Adult[Adult web] --> API[Application Worker]
    API --> Ledger[D1 ledger]
    API --> Jobs[Durable Workflows]
    Jobs --> Ledger
    Jobs --> Providers[Text and speech providers]
    Jobs --> Assets[Private R2]
    Reconciler[Scheduled reconciliation] --> Ledger
    Reconciler --> Jobs
    Viewer[Viewer Worker] --> Ledger
    Viewer --> Assets
```

The diagram shows application responsibilities. Payment and notification services connect through narrow application adapters; they are not part of the viewer deployment.

The child-viewer bundle is separate from adult commerce and administration. Its deployment receives no payment, email, or generation credentials. A separate hostname is not sufficient authorization: every viewer route must enforce its own capability scope, including byte-range playback, HEAD requests, and downloads.

## Hosting decision

Cloudflare Workers Paid, D1, private R2, and Workflows are the proposed baseline. One TypeScript repository contains the adult React application, a minimal viewer bundle, server modules, and shared validation schemas. The storefront can be prerendered.

| Option | Relevant tradeoff |
| --- | --- |
| Cloudflare | Small recurring base, integrated durable processing and storage, explicit runtime and database limits to validate |
| Vercel with Neon | Viable for a Next.js/Postgres-oriented implementation; separate compute, database, storage, and workflow meters |
| AWS serverless | Broad service and regional options; additional IAM and deployment configuration unless an established template already exists |

Pricing references reviewed for the design are [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [D1](https://developers.cloudflare.com/d1/platform/pricing/), [R2](https://developers.cloudflare.com/r2/pricing/), [Workflows](https://developers.cloudflare.com/workflows/reference/pricing/), [Vercel Pro](https://vercel.com/docs/plans/pro-plan), and [Neon](https://neon.com/pricing). Prices and quotas must be rechecked for the actual accounts before launch. Workload assumptions and contribution calculations belong in [economics](economics.md).

The initial design has no always-on VM, container cluster, Redis, independent queue layer, browser-rendering service, or self-hosted telemetry system. Additional components require a measured limitation or concrete capability. Workflow execution, memory, and payload limits must be verified using the [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [Workflow limits](https://developers.cloudflare.com/workflows/reference/limits/).

`waitUntil` is not the fulfillment engine. Long-lived obligations depend on durable database records, Workflows, and reconciliation rather than request lifetime.

## Durable fulfillment sequence

1. Confirm payment and persist the purchased entitlement and immutable offer/policy version. Unpaid sessions cannot invoke text or speech providers.
2. Validate a checklist and atomically freeze a revision with its submission timestamp, deadline, cost reservation, and outbox action.
3. Dispatch the deterministic Workflow instance for that order/revision. The reconciler repairs failed dispatch from the outbox.
4. Generate bounded text with a versioned prompt. Validate names, sibling separation, content restrictions, length, schema, and supported characters.
5. Render PDFs with fixed layouts and embedded fonts. Synthesize the approved companion script and store each MP3 once.
6. Validate the complete manifest and authorized accessibility of every promised asset.
7. Atomically publish the complete revision, queue the adult readiness notification, and record the reporting event.

Readiness and email delivery are independent. The package can be ready despite a bounced notification. A successful text response alone cannot establish package delivery.

All retries use stable logical action keys. Completed media is reused for viewing, replay, downloads, and notification resends. Corrections create a new immutable revision; the active manifest changes only after the replacement is complete, so assets from different revisions are never mixed.

## Provider selection and data gates

### Text

AWS Nova 2 Lite is a candidate, subject to output-quality, latency, cost, and privacy validation. The application must validate generated output rather than treating prompted JSON as a schema guarantee. Token limits and a bounded repair policy constrain work. Extended reasoning is unnecessary for the baseline unless evaluation establishes a benefit.

Before family information reaches the provider, the actual Bedrock account, project, region, and model must support and enforce the intended retention configuration. Invocation logging remains disabled for child content, and permissions restrict weakening those settings. This is a tested account/model configuration requirement rather than a general claim about every Bedrock model. References: [Nova model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-2-lite.html), [retention controls](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html), and [invocation logging](https://docs.aws.amazon.com/bedrock/latest/userguide/model-invocation-logging.html).

### Speech

Polly uses an approved stock voice after a listening and pronunciation evaluation. The calling account must have the intended effective AWS AI-services opt-out policy. An improvement-use opt-out is not a zero-operational-retention guarantee. Stored audio is reused under the applicable provider terms and customer policy. References: [Polly FAQ](https://aws.amazon.com/polly/faqs/) and [AWS AI-services opt-out](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_ai-opt-out_all.html).

Provider replacements must satisfy the same child-data, retention, contract, quality, and transfer gates. A cheaper model is not interchangeable merely because its response format matches an adapter.

### Rendering and untrusted content

PDF generation uses deterministic fixed layouts and embedded fonts, with application-level checks for long names, Unicode, page overflow, and missing glyphs. Native rendering dependencies or memory-heavy layouts are reasons to move rendering alone to another runtime if the Worker spike fails.

Generated text and adult input are data. Models receive no financial tools, browsing tools, or access to other orders. HTML and PDF text are escaped. Speech markup is constructed from approved fields rather than passed through from user input or model output. A reviewed template fallback is permitted only if it meets the full advertised personalization and asset contract.

## Consistency and external effects

D1 transactions can guard local state transitions; they cannot include a Stripe request, provider request, or Workflow creation. Each external effect needs an explicit durable intent, stable action identity, bounded retry policy, and reconciliation. [D1 batch transaction semantics](https://developers.cloudflare.com/d1/worker-api/d1-database/) inform implementation, but application predicates and constraints establish the actual invariant.

A conditional revision update followed by an unconditional outbox insert is unsafe when the update affects zero rows. Guarded statements and uniqueness constraints must prevent an action from being scheduled unless its state transition was accepted.

A timeout can occur after a provider accepts billable work. Attempts therefore include an unknown-outcome state. Reconciliation is preferred when supported; otherwise repetition remains bounded and costed. The architecture does not claim exactly-once external generation. Workflow state holds opaque IDs and compact results rather than audio blobs or unnecessary child content.

## Private asset delivery

R2 buckets remain private. The Viewer Worker validates a purpose-bound session and streams only the permitted asset. Every asset operation enforces order/revision scope, revocation, and expiry. Personalized responses are excluded from shared public caches and use private/no-store policies. Generic static assets can be cached separately.

Capabilities use high-entropy random secrets, hashed at rest. A fragment-to-POST exchange can keep raw bearer material out of request URLs and link previews; the secret is removed from visible browser history after exchange. A complete security design still covers referrers, error reporting, browser history, and downstream requests. Object-name secrecy and `noindex` are not access controls. See [R2 public-bucket behavior](https://developers.cloudflare.com/r2/buckets/public-buckets/) and [privacy and security](privacy-and-security.md).

## Scaling boundaries

Admission capacity accounts for paid unfinished orders and still-payable checkout reservations. Shared durable concurrency controls protect provider quotas across all Workflow instances. Sales can pause while accepted work, access recovery, and refund processing remain available.

Current operating thresholds, financial exposure limits, and incident workarounds belong in private runtime configuration. Public examples describe the controls without presenting illustrative values as tested production limits.

Indexed small order records suit the proposed D1 workload, but burst writes, contention, database size, and migration behavior require measurement. A move to Postgres is justified by a demonstrated database requirement. A larger orchestration stack is justified only after the simpler design's limits are established.

## Observability and recovery

The durable order/payment/refund ledger is business truth. Traces support diagnosis. An absent span cannot establish missed delivery, and a successful span cannot establish accessible completion.

Native Cloudflare observability is the starting point. [OTLP-compatible export](https://developers.cloudflare.com/observability/export/opentelemetry/) permits a later destination without changing financial decision authority. Metrics use bounded labels. Diagnostic spans may include opaque IDs but exclude child content, contact information, OTPs, and bearer capabilities.

Independent heartbeat monitoring detects failures outside the application's own telemetry path. Database restore freezes mutations, reconciles external payment/refund state, invalidates restored authority, and reapplies later deletions before reopening access. [Operations](operations.md) defines the recovery procedure and deletion manifest.

## Related documents

- [Product requirements](product.md)
- [Data model and API contracts](data-and-api.md)
- [Operations](operations.md)
- [Decisions](decisions.md)
- [Implementation plan](implementation-plan.md)
- [Acceptance criteria](acceptance-criteria.md)
- [Sources](sources.md)

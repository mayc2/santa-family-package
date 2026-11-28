# Operations, delivery, and recovery

Status: proposed operating design, 28 November 2026. Timings, provider capacity, and automated actions require implementation and validation before public sale.

Normal fulfillment, retries, notifications, and verified failure refunds are designed for automation. The operator receives concise reports and a small exception queue. Privacy requests, disputes, fraud, incidents, and ambiguous complaints still require accountable handling.

## Delivery policy

Payment creates access to a resumable entitlement. A valid checklist submission creates an immutable production deadline. An unfinished checklist has no production timer and receives no automatic inactivity refund.

The proposed outer deadline is 30 minutes after accepted submission, with a normal completion target below five minutes. An accepted correction has its own proposed 30-minute deadline. A confirmed objective defect begins a proposed 30-minute repair window. Advertising any timing depends on measured worst-case package and pilot-load results.

Delivery means that the complete validated package is accessible in the adult portal. The asset manifest must include every promised file for every child. Notification delivery is a separate event. Neither an email open nor a successful text-generation span establishes completion.

## Automatic refund verifier

Scheduled monitoring and authenticated delivery-help requests call the same deterministic function. Its inputs are the durable payment, offer/policy snapshot, accepted revision, immutable deadline, actual readiness/access evidence, existing refund actions, and dispute state.

The verifier must:

1. Establish a paid entitlement and the applicable service obligation.
2. Distinguish unfinished personalization from submitted production.
3. Confirm the objective failure or deadline miss using durable evidence.
4. Resolve existing refunds and disputes before creating another financial effect.
5. Persist one order-level refund obligation with its reason, amount, and original payment.
6. Execute or reconcile that obligation using a stable provider idempotency key.
7. Show the actual requested, pending, succeeded, or failed state.

A refund request is not a completed money return. Provider failure or insufficient balance may delay execution. Unknown outcomes are reconciled against the original payment and known refund reference before retry. A concurrent dispute follows a separate path to prevent double credit. [Stripe refund behavior](https://docs.stripe.com/refunds) and [idempotency limits](https://docs.stripe.com/api/idempotent_requests) are implementation references.

Late production cannot erase an owed refund. Publication and deadline checking use guarded transitions, actual timestamps, and immutable original facts. Neither a correction nor a repair resets the initial delivery history.

On refund eligibility, the system stops starting additional billable production and revokes unused correction entitlement. Already accepted provider requests may still incur charges. A complete validated package already produced, or completed by in-flight work, may remain available as goodwill for the disclosed access period. No new billable work starts merely to finish a refunded package. Incomplete failed outputs follow the content-deletion schedule.

Customer preference changes and buyer-entered typos use the correction flow. Objective platform defects do not consume that allowance. An unresolved subjective complaint reaches the exception queue; a language model alone does not decide financial eligibility. Statutory cancellation rights remain distinct from inactivity and service-failure rules.

## Bound work before accepting payment

The package has finite child and correction allowances. Production has application-level input, output, retry, concurrency, and spending controls. Successful outputs are stored once and reused; playback, downloads, resends, and ordinary status checks cannot trigger fresh generation.

Every accepted obligation reserves capacity and expected production funds. Exact pilot ceilings, risk budgets, and incident settings are maintained in private runtime configuration. Published examples are illustrative and cannot substitute for maximum-size package benchmarks.

Admission counts both paid unfinished obligations and still-payable Checkout reservations. Capacity is reserved before session creation, converted once on payment, and released only after provider-confirmed expiry or failure. A local timeout cannot release a reservation while the external session remains payable. Pausing new sales does not cancel an open session or a purchased entitlement.

Shared durable leases or equivalent concurrency controls keep aggregate provider requests below verified account quotas. A per-Workflow limit alone cannot constrain the whole service. Retry policies account for an uncertain billable outcome after a provider timeout and prefer reconciliation where supported.

Sales pause when backlog age, projected completion time, provider health, available cash, or reserved capacity threatens existing obligations. Portal access, paid work, refunds, retention, and recovery remain prioritized. A platform-wide spending stop must not disable the refund path before checkout is stopped. Provider alerts supplement application controls rather than replacing them.

## Reconciliation

The scheduled reconciler operates independently of the happy-path Workflow. Indexed scans cover pending outbox actions, stale claims, accepted jobs missing execution, expired deadlines, uncertain provider actions, notifications, refunds, open Checkout reservations, and retention tasks.

Every action has a stable logical identity. A recovery pass resumes from durable evidence rather than repeating an entire order. Only expired leases are reclaimed, and concurrent reconcilers cannot own the same action without a guarded transition.

| Failure | Recovery behavior |
| --- | --- |
| Crash during submission | Revision/outbox transaction is accepted once or remains editable |
| Crash after submission commit, before dispatch | Outbox repair starts or finds the same Workflow instance |
| Provider outage | Bounded backoff, approved quality-preserving fallback, independent deadline checks |
| Timeout after provider acceptance | Record unknown outcome, reconcile where possible, bound and budget any repeat |
| Stalled Workflow | Inspect durable stage and action status; resume only eligible missing effects |
| Email bounce | Preserve package access; authenticated contact recovery and bounded resend |
| Hosting outage | Independent monitor records missed heartbeat; recovery reconciles overdue work and refunds |
| Database restore | Freeze mutations, reconcile money and objects, revoke restored authority, reapply deletions |
| Seasonal inactivity | Preserve monitored entitlement access and funding for later fulfillment |

An independent monitor observes the application heartbeat and an appropriate external availability check. A hosting outage may delay execution of a refund that is still owed; absence of internal telemetry cannot make that obligation disappear.

## Observability

The order/payment/refund ledger answers whether an order was paid, submitted, delivered on time, or refunded. OpenTelemetry explains latency and failure causes. Missing spans are not proof of failure, and successful spans are not proof of complete delivery.

Instrument payment confirmation, checklist submission, dispatch, text generation, synthesis, rendering, manifest validation, readiness, notification, and refund reconciliation. Routine successful traces can be sampled. Critical failures receive explicit redacted event records, and financial/state transitions remain unsampled durable records. Head-based sampling cannot guarantee that every later error trace survives.

Metric dimensions are bounded by stage, status, and provider. Order/revision IDs belong only in protected diagnostic contexts where necessary. Names, letter text, contact details, audio, OTPs, complete private URLs, and bearer capabilities are excluded from telemetry and exception dumps.

Native Cloudflare observability is the baseline, with optional [OTLP export](https://developers.cloudflare.com/observability/export/opentelemetry/). Export retention, access, cost, and redaction must be verified before enabling a destination.

## Daily report

| Area | Required measures |
| --- | --- |
| Funnel | Checkout starts, paid orders, checklist starts/submissions, ready packages, aged unfinished entitlements, correction usage |
| Delivery | On-time readiness, p50/p95 duration, overdue/terminal failures, notification bounces, provider errors and throttling |
| Money | Gross payments, refunds by actual state, processor fees, measured generation usage, allocated infrastructure, acquisition spend, contribution before tax/labor |
| Obligations | Unused paid entitlements and value, reserved production cost, pending refund cash, disputes, unresolved exceptions |
| Health | Oldest backlog, stale Workflow/outbox leases, reconciler heartbeat, budget/quota headroom, backup/restore status |

An unfinished-order snapshot cannot be presented as earned margin or used to remove eventual fulfillment cost from the forecast. Cash received, earned revenue, and outstanding obligations are separate measures. The [cost model](economics.md) budgets eventual redemption of every paid order.

## Acquisition measurement

The essential-only launch records aggregate campaign spending and optional adult-entered promo/source responses. Operational conversions derive from the ledger. Automatic visitor IDs, session replay, marketing pixels, advertising matching/CAPI, retargeting, and child behavioral analytics are outside the baseline.

Blended paid-order acquisition cost equals acquisition spending divided by paid orders, with organic traffic and incomplete source coverage disclosed. Campaign-level acquisition cost requires sufficient attribution evidence. A precise visitor-to-purchase conversion rate requires a valid measured denominator; advertising click estimates and product-session conversion are separate measures.

Later tracking integrations require their own lawful-basis/consent design and observed browser/network verification. Server-side, hashed, or cookieless processing is not automatically exempt. Relevant technical scope is described in the [EDPB guidance](https://www.edpb.europa.eu/system/files/documents/2024-10/edpb_guidelines_202302_technical_scope_art_53_eprivacydirective_v2_en_0.pdf).

## Alerts and operator actions

Immediate interruption is reserved for refund execution failure, suspected cross-order access, material payment mismatch, loss of required monitoring, or inability to fulfill accepted obligations. Routine OTP retries and successful recovery belong in the daily report.

The operator view exposes redacted affected-order references, current state, provider references, and narrow safe actions: resume reconciliation, retry an eligible notification, revoke a link, pause new sales, or inspect a refund failure. Every privileged action records the actor and reason. A generic rerun-all action is excluded because it can repeat billing or money movement.

## Deployment and release

Preview/staging and production use separate databases, buckets, payment modes, and secrets. Staging contains synthetic family data only. Dependencies and prompt/template/model/voice versions are pinned, and each produced revision records the relevant deployed version.

The release sequence is:

1. Run type checks and focused tests for state transitions, authorization, duplicate events, deadline/refund races, and escaping.
2. Exercise a synthetic maximum-size order in preview: payment fixture, draft, submission, text/audio/PDF validation, viewing, correction, and refund fixture.
3. Apply backward-compatible database migrations, then deploy Workers and Workflow definitions while preserving compatibility for in-flight instances.
4. Run production-safe health checks and inspect heartbeat/report outcomes.

Code rollback must not reverse money movement or drop required data. Existing Workflow instances need compatible execution until drained. [Implementation milestones](implementation-plan.md) and [acceptance criteria](acceptance-criteria.md) define the release gates.

## Restore and deletion safety

D1 point-in-time recovery is the proposed database recovery mechanism; the reviewed paid-plan window is 30 days. An actual staging restoration must verify the documented behavior. Independent exports, if introduced, require encryption, access control, bounded retention, and a tested recovery purpose. Reference: [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/).

A minimal deletion manifest lives outside the database snapshot being restored, such as a separate private R2 audit prefix. It records only opaque identifiers, scope, and deletion time. Its retention must cover the recovery horizon with a documented safety margin. Deletion intent is durable before removal, and reconciliation resolves interrupted deletion.

Restore procedure:

1. Freeze mutations and restrict access to restored state.
2. Reconcile payment/refund facts against Stripe and compare active object versions.
3. Advance session/capability epochs, invalidate restored sessions, and remove restored OTP records.
4. Reapply deletions recorded after the restored snapshot, including affected objects and child-content copies.
5. Resume missing outbox and Workflow effects from verified durable facts.
6. Check invariants, reports, and the independent heartbeat before reopening ordinary access.

Recovery must not duplicate a refund, revive revoked authority, or expose child data previously deleted.

## Operating cadence

| Cadence | Required work |
| --- | --- |
| Before launch | Market/entity policy, payments/tax, domain/email authentication, quotas, provider data controls, voice/font rights, privacy and consumer terms |
| Daily while selling | Health/money/obligation report and unresolved exceptions |
| Regularly | Dependency patches, bounce/spend review, provider terms/model availability, recovery readiness |
| Before holiday peak | Maximum-size and concurrent-load evaluation, quotas, content quality, failure recovery, promise review |
| Off season | Monitored paid-entitlement resume path, necessary authentication/access, funded later fulfillment; optional subscriptions reduced only after those paths are verified |

Automation reduces repetitive work. It does not eliminate the need to resolve disputes, assess incidents, fulfill privacy requests, or honor outstanding purchases if the service closes.

## Related documents

- [Product requirements](product.md)
- [Architecture](architecture.md)
- [Data model and API contracts](data-and-api.md)
- [Privacy and security](privacy-and-security.md)
- [Economics](economics.md)
- [Acceptance criteria](acceptance-criteria.md)

# Implementation plan

Status: implementation started. The local Workers, telemetry, test harness, repository checks, and dry-build pipeline are implemented. Customer features, provider integrations, live deployment, and the product acceptance scenarios remain unfinished. Proposed commercial settings require approval and validation before becoming a public offer.

The build sequence follows the obligations created by a purchase: preserve access to a paid entitlement, accept an immutable personalization revision, produce a complete private package, and resolve a verified delivery failure correctly. Privacy, authorization, spending controls, and recovery are part of those boundaries from the first implementation.

Related documents: [product](product.md), [architecture](architecture.md), [data and API](data-and-api.md), [privacy and security](privacy-and-security.md), [operations](operations.md), [economics](economics.md), [acceptance criteria](acceptance-criteria.md), [decision register](decisions.md), [task backlog](backlog.md), and [runtime workflows](workflows.md).

## Milestones and dependencies

M1 has started with the local runtime, instrumentation, testing, and CI foundation. No milestone is complete; the full synthetic order flow and provider spikes remain outstanding. Task-level status and dependencies are maintained in the [backlog](backlog.md). A later milestone cannot substitute for an unresolved prerequisite.

| Milestone | Dependency | Deliverable | Exit evidence |
| --- | --- | --- | --- |
| M0 — Confirm the product and processing boundary | None | Versioned offer, launch-market assessment, data-flow map, provider register, and decision owners | Every sale-blocking decision has an explicit outcome; no assumption is represented as legal approval |
| M1 — Prove runtime and provider compatibility | M0 for any processing involving personal data | Synthetic package prototype, auth/storage spike, and measured provider/runtime behavior | Maximum-size package renders correctly; data settings and quotas are verified; incompatible dependencies have an approved replacement |
| M2 — Preserve payment and access | M1 | Hosted Checkout, durable payment inbox, paid entitlement, adult OTP, and scoped checkout return | A paid order survives redirect failure and duplicate events; a typed email never exposes earlier orders |
| M3 — Accept personalization safely | M2 | Resumable checklist, authority gate, adult setup invitations, and atomic submission/outbox | Concurrent edits and repeated submission produce one immutable accepted revision; unfinished entitlements remain available |
| M4 — Produce and present the package | M3 | Durable workflow, bounded provider adapters, PDFs/audio, private manifest, adult review, child presentation, and corrections | Complete artifacts pass content, access, layout, and revision consistency checks before readiness |
| M5 — Recover and resolve failures | M2–M4 | Independent reconciliation, deadline verifier, refund ledger, provider reconciliation, admission and spending controls | Failure injection demonstrates no duplicate money movement, no erased deadline obligation, and no stranded paid work |
| M6 — Prove privacy and operation | M4–M5 | Redacted reports, deletion jobs, recovery runbooks, browser inventory, rights/incident exercises, and restore test | Financial reconciliation, revocation, deletion, accessibility, and peak-load evidence satisfy release gates |
| M7 — Controlled release | M0–M6 | Approved terms, measured promise, configured limits, monitored pilot, and release checklist | Synthetic release rehearsal passes; pilot obligations stay within verified capacity and funded exposure |

## M0 — Product, legal, and data boundary

The following inputs must be resolved before accepting real payments:

- Selling entity, establishment, initial countries, language, currency, and tax treatment.
- Exact package contents, price, child limit, correction entitlement, file-access period, and supported devices.
- Lawful basis by processing purpose, child-directed-service assessment, parental-authority method where required, applicable notices, and consumer cancellation requirements.
- Approved processors, actual account and region settings, international transfers, retention, and deletion responsibilities.
- Domain ownership and name rights, transactional sending identity, font rights, and approved stock voice.
- Total experimental-loss budget, refund liquidity, maximum outstanding obligations, and rules for pausing new sales.

The working commercial proposal is US-first, English, USD, a $9.99 package for up to four children, one customer correction within seven days, and 90-day completed-file access. These values remain proposals. A 30-minute production deadline is a candidate promise that requires measurements from M1 and M6.

The authority gate precedes collection of child details. A purchaser may pay without a recipient email and subsequently delegate setup to an appropriate adult. Payment and mailbox verification are not substitutes for any legally required parental verification.

## M1 — Technical spikes

Each spike uses synthetic family details and produces a recorded pass/fail outcome. Live child data is excluded from development, previews, benchmarks, and public evidence.

Instrumentation and failure testing precede customer features. The implemented [development foundation](development.md) supplies native Worker tests, a captured application-telemetry sink, deterministic timing tests, redaction sentinels, and automated dry builds. Each subsequent task extends those tests and instruments its own boundaries. Daily reports and operator dashboards build on this foundation in M6; they are not the point at which observability first appears.

| Spike | Required proof | Fallback decision if unsuccessful |
| --- | --- | --- |
| Workers and AWS requests | Request signing, selected-region connectivity, response limits, timeouts, and least-privilege credentials work in the actual Worker runtime | Replace the adapter or isolate the incompatible task behind an approved runtime; reassess cost and data flows |
| Text generation | Approved model returns safe, schema-valid text with correct names, sibling separation, bounded length, and usable personalization | Adjust bounded validation/repair; use a reviewed template only if it meets the same promise; otherwise change the offer before sale |
| Provider data controls | Actual account/project/region retention configuration and disabled content logging are effective; voice service improvement opt-out is effective where required | Block the provider path until an approved configuration or alternative exists |
| Narration | Stock voice, pronunciation handling, duration, allowed speech markup, and stored replay meet the package requirements | Select another approved stock voice or change the advertised audio offer before sale |
| PDF rendering | Embedded fonts, supported Unicode, maximum names, page bounds, and downloadable output work without a browser-rendering dependency | Use a compatible renderer or constrain validated inputs with clear product rules |
| D1 and adult authentication | Selected auth adapter supports explicitly hashed OTP storage, atomic consumption, shared throttles, session rotation, and migration behavior | Replace unsupported adapter behavior with a small verified implementation or choose another supported persistence path |
| Atomic domain transitions | Conditional revision updates, unique actions, refund obligations, and outbox writes enforce invariants under concurrent requests | Correct the SQL/constraints before payment integration; transaction grouping alone is insufficient |

Measured time and cost include the maximum family size, one correction round, schema repair, permitted transient retries, storage, and authorized asset validation. A successful model call alone does not establish package readiness.

## Proposed code organization

The codebase uses one TypeScript repository with two deployment entry points. The following table is the target layout. The adult/viewer handlers, observability helper, timing classifier, and initial tests exist; other components remain planned.

| Path | Responsibility |
| --- | --- |
| `src/adult-web/` | Storefront, paid confirmation, checklist, adult review, help, and operator UI |
| `src/santa-viewer/` | Minimal read-only presentation bundle with audio controls and generic expired-link screens |
| `src/worker-api/` | Adult HTTP routes, payment/email webhooks, scheduled reconciliation, and privileged authorization |
| `src/viewer-worker/` | Viewer capability exchange and authorized object/range delivery; no payment, email, or generation credentials |
| `src/domain/` | Entitlements, revisions, state transitions, deadline policy, refund decisions, and money invariants |
| `src/shared-schema/` | Request/response schemas, validated personalization, manifest types, and safe rendering inputs |
| `src/fulfillment/` | Workflow definition, stage checkpoints, durable action dispatch, and revision publication |
| `src/providers/` | Narrow Stripe, email, text, and speech adapters with bounded inputs and explicit outcome types |
| `src/rendering/` | Versioned letter/certificate templates, font handling, and audio-script preparation |
| `src/observability/` | Field allowlists, bounded metric dimensions, trace attributes, and redacted event/report formatting |
| `migrations/` | Reviewed forward-compatible schema and index changes |
| `tests/` | Domain tests, database/concurrency integration tests, contract fixtures, and browser acceptance tests |
| `fixtures/synthetic/` | Fictional families, generated-content edge cases, webhook fixtures, and redaction sentinels |

Deployment configuration separates preview/staging and production bindings, Stripe modes, databases, buckets, origins, and secrets. Shared business modules do not imply shared authority. Actual service credentials and production risk settings remain outside the public repository.

## Boundary contracts

Contracts are validated server-side and versioned with the offer and policy. Client-provided fields cannot select a payment amount, grant an entitlement, change an owner, or authorize a refund.

| Boundary | Required behavior |
| --- | --- |
| Checkout creation | Reserve admission before creating a payable session; use server-owned price/currency; bind a return grant to a random browser nonce and that new order |
| Payment event ingestion | Verify the signature against the required raw body; persist/deduplicate the event; verify amount, currency, product, and payment relationship; reconcile delayed or reordered state |
| Paid return | Resolve verified server payment state; grant access only to the new purchase; require verified adult identity for earlier orders |
| Draft save | Require purchaser/helper scope and expected draft version; persist only valid allowed fields; return a visible conflict or unsaved state when rejected |
| Submission | Validate authority and paid entitlement; atomically freeze the revision, `submitted_at`, `deadline_at`, policy snapshot, spend reservation, and unique outbox action |
| Provider invocation | Use server-configured destinations, bounded schemas, and logical action/attempt identifiers; classify accepted, failed, and unknown outcomes explicitly |
| Revision publication | Verify the complete expected manifest, matching revision, content checks, object bytes, MIME types, checksums, and authorized access before recording immutable readiness evidence |
| Refund decision | Read durable policy/payment/deadline/manifest/dispute facts; create one permanent obligation; never base eligibility on missing telemetry or an LLM decision |
| Refund execution | Apply integer minor-unit amounts in the original payment currency; prevent refund totals exceeding paid amounts; reconcile pending and unknown outcomes against the original payment |
| Viewer access | Redeem only a purpose-bound capability; authorize every object, `HEAD`, range, and download operation; enforce expiry and revocation independently of filenames |
| Deletion | Record durable deletion intent outside the database recovery boundary, remove permitted content, and preserve only justified financial/entitlement records |

All deadlines use server-recorded UTC instants. Clock, provider, and storage interfaces must be replaceable by controlled fixtures in tests. A durable action identifier cannot be treated as a guarantee that an external provider executes exactly once.

## M2–M3 — Payment, identity, and checklist

The first vertical slice completes a synthetic purchase, closes the browser, resumes through verified adult access, saves a draft, and accepts exactly one submitted revision.

Implementation order:

1. Establish database migrations, explicit state axes, idempotency records, and the offer/policy snapshot.
2. Implement webhook verification/inbox and authoritative payment reconciliation.
3. Add Checkout creation with admission reservation and the scoped browser return grant.
4. Add adult OTP/session handling and per-resource authorization. Operator identity remains separate and MFA-protected.
5. Add the authority gate, checklist schemas, optimistic draft saves, and visible save/conflict state.
6. Add purchaser-created helper invitations, atomic claim/submission behavior, revocation, and billing isolation.
7. Implement atomic submit/outbox behavior and bounded incomplete-checklist reminders.

Unfinished checklists have no production deadline, automatic inactivity refund, or silent entitlement expiry. Draft retention may delete child information while leaving the purchase resumable with fresh details.

## M4 — Fulfillment and presentation

The workflow is keyed deterministically by order and revision. Every completed side effect has a durable record that permits resuming without regenerating known successful artifacts. Unknown provider outcomes remain explicit and any repeat is bounded and charged to the order budget.

The generation path validates text, builds fixed-layout PDFs, synthesizes the shorter narration, stores versioned artifacts privately, and verifies the full manifest. The ready transition atomically publishes one matching revision. Audio, PDFs, and letters from different revisions cannot be combined.

The adult portal provides review, downloads, correction, and a separate child-viewing capability. The viewer bundle contains no purchasing controls or operational administration. Required operator/privacy information remains accurate and accessible. A separate domain reduces accidental commercial exposure without promising that the business relationship is undiscoverable.

An accepted customer correction has a separate revision and deadline. The previous complete package stays available while a valid replacement is prepared. An objective service defect does not consume the customer correction allowance. No viewing, replay, download, or notification resend invokes a billable generation provider.

## M5 — Reconciliation, refunds, and bounded exposure

Scheduled reconciliation runs independently of the original request and workflow. It repairs missing dispatch, stale leases, notifications, overdue fulfillment, payment discrepancies, and refund state. Proactive checks and the authenticated delivery-help action use the same deterministic verifier.

The verifier preserves the original submission/deadline/readiness facts. Late completion cannot erase a refund obligation. A refund request accepted by Stripe is represented as requested or pending until completion is confirmed. A dispute takes a separate route so that dispute credit and a refund cannot return the same money twice.

Once a full-refund obligation is created, the system stops starting new billable production and unused corrections. In-flight work can still incur cost. A complete package produced before or by already-running work may remain available under the disclosed goodwill rule; extra production is not started to finish a refunded order.

Capacity controls count both paid unfinished obligations and still-payable Checkout reservations. Reservations are converted once on payment and released only after authoritative expiry/failure. A local timeout or a paused sales screen does not invalidate a payable session. Provider concurrency is controlled across workflows rather than independently inside each job.

Sales and acquisition can pause while existing fulfillment, portal access, recovery, and refunds remain operational. Generation budgets do not cap advertising losses, stolen-key spending, payment fraud, or disputes; each exposure needs its own bounded control.

## M6 — Evidence and recovery

Verification focuses on material invariants and failure boundaries rather than test counts.

| Evidence class | Scope |
| --- | --- |
| Domain and database | Entitlement checks, atomic transitions, unique actions, integer money arithmetic, immutable deadline history, and concurrent claims |
| Provider contracts | Signed webhooks, duplicate/reordered events, timeout-after-acceptance, delayed status, pending refunds, and idempotency lifetime limits |
| Browser and authorization | Two unrelated families, helper isolation, checkout identity confusion, CSRF, revoked capabilities, `HEAD`/range requests, cache behavior, and generic previews |
| Privacy | Synthetic sentinel searches across logs/provider records/workflow state, actual cookie/network inventory, retention sweeps, rights requests, and transfer/configuration evidence |
| Resilience | Lost dispatch, stale leases, provider outage, platform heartbeat loss, refund/readiness races, and restoration to before a refund/revocation/deletion |
| Product quality | Maximum input lengths, Unicode/font coverage, pronunciation, accessibility, mobile downloads, audio interaction, and complete asset manifests |
| Load and cost | Peak simultaneous maximum-size submissions, provider quotas, database contention, memory, job duration, actual cost, and remaining obligation headroom |

A restore rehearsal freezes mutations, reconciles external payments/refunds and object versions, invalidates sessions/capabilities, removes restored OTP records, and reapplies subsequent deletions before access resumes. Rollback procedures never drop paid entitlements or blindly repeat financial actions.

The release evidence matrix maps every [acceptance criterion](acceptance-criteria.md) to a result, environment, deployed revision, and review date. Public evidence contains synthetic inputs and redacted summaries only. Private operational evidence can retain the references necessary for an authorized review without publishing secrets or family content.

## M7 — Release and operation

Release requires all mandatory criteria to pass, provider configurations to match the approved register, and unresolved issues to have an explicit launch decision. A measured deadline, funded obligations, functioning operator recovery, and verified privacy/consumer requirements are prerequisites to accepting live payment.

The release sequence is:

1. Type-check and run focused invariant/integration tests.
2. Exercise a complete synthetic maximum-size order in staging, including correction and a refund fixture.
3. Apply forward-compatible migrations and deploy entry points/workflow definitions while preserving compatibility with in-flight instances.
4. Verify production-safe health probes, report delivery, independent heartbeat monitoring, and rollback readiness.
5. Open a capped adult pilot with configured acquisition and financial exposure limits.
6. Increase capacity only when measured completion time, quality, support demand, provider quotas, and unit economics support the change.

Daily reporting covers payments, true refund states, measured cost, pending obligations, delivery performance, and unresolved exceptions. Off-season operation preserves access and a monitored path to fulfilling paid unfinished orders. Dependency maintenance, rights requests, disputes, and ambiguous complaints remain explicit operator responsibilities.

## Definition of the first release

The first release is complete when an authorized paid purchase can reliably produce the entire promised private package or receive the correct service-failure resolution, without cross-family disclosure or duplicate money movement. The offering remains one family package. Expansion into new tiers, live chat, mailboxes, video, or physical delivery follows evidence about the existing funnel and operations.

Implementation progress is tracked separately from the existence of these documents. No milestone or acceptance criterion is complete merely because its design is written down.

# Runtime workflow contracts

Status: **design contracts with a local synthetic implementation; no deployed execution established**, 28 November 2026. This document specifies behavior rather than proving a production payment integration or delivery guarantee. The contracts refine the [product](product.md), [architecture](architecture.md), [data model](data-and-api.md), and [operations](operations.md). The [D1 ledger](../src/storage/order-ledger.ts), [independent supervisor](../src/operations/service.ts), [retention service](../src/operations/retention.ts), and [aggregate reports](../src/operations/reports.ts) now exercise these contracts against local D1/R2 fixtures.

Local implementation proves synthetic orders and failure recovery through the [ledger tests](../tests/storage/order-ledger.test.ts) and [operations tests](../tests/operations/operations.test.ts). Paid providers, production infrastructure, and customer traffic follow the technical, privacy, economic, and release gates in the [implementation plan](implementation-plan.md).

## Execution model

Business workflows describe responsibilities, not separate orchestration services. The baseline has one fulfillment Workflow definition, instantiated for each accepted order revision. Application handlers accept commands and provider events. An independent scheduled reconciler repairs missed effects and processes bounded maintenance work. All share the durable ledger and narrow provider adapters.

| Contract | Execution owner | Durable result |
| --- | --- | --- |
| WF-01: purchase and access | HTTP handlers, payment webhook inbox, reconciliation | One paid entitlement and correctly scoped adult access |
| WF-02: checklist and submission | Authorized HTTP commands and transactional outbox | One immutable accepted revision and its original deadline |
| WF-03: production and correction | One Cloudflare Workflow per order/revision | A complete validated manifest or an explicit failure state |
| WF-04: notifications and reminders | Outbox dispatcher and scheduled due-action processing | Bounded message attempts, actual delivery status, opt-out state |
| WF-05: verification and refunds | Independent scheduled reconciliation, shared verifier, refund adapter | One permanent order-level refund obligation and reconciled financial result |
| WF-06: retention and restore | Scheduled deletion batches; restricted recovery procedure | Completed deletions and safe restoration without revived access or data |
| WF-07: reports and alerts | Scheduled aggregate calculation and event-driven critical alerts | Redacted operational, obligation, and money reports |

Cloudflare supports durable step execution and per-step retry configuration. Steps still need application idempotency around external effects; a request may have committed before its response was lost. Separate steps checkpoint unrelated operations so later failures do not require replaying completed work. See [Rules of Workflows](https://developers.cloudflare.com/workflows/build/rules-of-workflows/) and [sleeping and retrying](https://developers.cloudflare.com/workflows/build/sleeping-and-retrying/).

The proposed reconciler uses a Worker `scheduled` handler, with indexed bounded batches and durable cursors. It does not depend on the fulfillment instance reaching a timeout step. Cloudflare also supports directly scheduled Workflows; using that option later would not remove the need for independent supervision of individual orders. Neither option requires a new queue service. See [triggering and inspecting Workflows](https://developers.cloudflare.com/workflows/build/trigger-workflows/).

## Shared contracts

### Identities and durable effects

| Identity | Scope and purpose |
| --- | --- |
| Checkout attempt | One server-selected offer, capacity reservation, and provider session creation intent |
| Provider event | Verified provider plus event ID; unique inbox record before applying the event |
| Submission | Order, draft version, and idempotency key; a repeated accepted command returns the same revision |
| Fulfillment instance | Deterministic opaque order/revision key; dispatch retries find or create the same instance |
| Production action | Order/revision, stage, and child slot where relevant; attempts belong to this logical action |
| Notification | Order, revision if applicable, message purpose, and bounded sequence number |
| Refund obligation | Permanent order-level identity, independent of provider idempotency retention |
| Deletion | Opaque target, scope, and policy cutoff; repeat execution completes the same intent |
| Report run | Reporting period, event watermark, and aggregate version |

Every external effect has durable intent, an owner lease, an outcome, and reconciliation behavior. Conditional transitions and unique constraints protect concurrent callers. An outbox insertion must depend on the successful state transition; an unconditional insert after a failed conditional update is forbidden.

Attempt records distinguish known success, known failure, and unknown outcome. Expiring a lease does not prove an external request failed. Stale workers cannot publish new results or initiate additional effects after losing ownership; already accepted external work may still finish and cost money. Unknown outcomes are reconciled where supported before any bounded, budgeted repeat.

Workflow instance state is an execution checkpoint, not the financial or long-term entitlement record. Current platform limits include finite completed-state retention and bounded payloads. Persist durable business facts in D1 and artifacts in private R2. Workflow payloads and step returns contain opaque references and compact status, not child text, email addresses, tokens, PDF bytes, or audio. See the [Workers API](https://developers.cloudflare.com/workflows/build/workers-api/) and [Workflow limits](https://developers.cloudflare.com/workflows/reference/limits/).

### Invariants

- Paid unfinished orders remain resumable obligations. Inactivity creates neither a production deadline nor an automatic refund.
- Valid submission records the revision, immutable deadline, cost reservation, and dispatch intent atomically. Browser lifetime and notification delivery do not govern production.
- The ledger determines payment, readiness, deadlines, and refund obligations. Traces diagnose behavior; missing traces do not prove failure.
- Readiness requires every promised asset for every child and working authorized access. No stage or provider success can substitute for complete-manifest validation.
- Each new billable attempt checks current entitlement, refund/stop state, remaining budget, deadline, and shared provider capacity inside the action attempt. A previously checkpointed preflight result cannot authorize a later call.
- Refund eligibility stops additional billable work and unused corrections. In-flight work can finish; complete goodwill access never cancels an owed refund.
- External execution is not assumed to be exactly once. Durable uniqueness, provider idempotency, and reconciliation preserve one logical outcome.
- Retries, replacements, and restoration cannot reset the original deadline or erase financial history.
- Applicable legal cancellation rights follow a distinct policy path. Unfinished personalization is not itself a service-failure finding.

## WF-01: checkout, payment, and adult access

**Trigger and preconditions.** An adult selects the single offer. The server selects amount, currency, and immutable offer/policy version. Admission remains open and sufficient capacity and eventual production funds are reserved before a payable Checkout session is created. No child or recipient email is required.

**Durable records and steps.** Persist the checkout attempt, reservation, creation intent, and hashed browser-return nonce. Create or reconcile the provider session using the attempt's stable identity. Record its provider reference. A verified webhook enters the unique inbox; processing checks payment status, amount, currency, product, and order relationship before converting the reservation to one paid entitlement. The return page reads verified server state and may invoke the same reconciliation logic; its URL cannot establish payment.

The original browser can receive a limited grant bound to its nonce and verified new checkout. That grant covers only the new order. It does not verify the entered email or expose other orders with that email. Returning adults use the proposed OTP integration: hashed short-lived codes, atomic single use, shared send/attempt limits, and appropriate identity scope. Operator authentication is separate.

**Success.** One durable paid entitlement, a usable checklist access path, and one access-message intent exist. Closing the browser does not lose the order. The purchaser can proceed or copy a scoped setup invitation without identifying a child or another adult at checkout.

**Failure and recovery.** Duplicate/out-of-order events reconcile to the same state. A missing webhook or unknown session-creation outcome is resolved against the provider. A reservation remains counted while its session can still accept payment; release requires authoritative expiry or failure. A sales pause does not invalidate an existing payable session. Payment mismatches and unrecoverable paid-access defects enter explicit exception/service-failure handling. An order ID alone cannot recover ownership or change contact details.

**Cost and data boundaries.** No generation occurs here. Rate limits and reservation limits constrain checkout and OTP abuse. Webhook signatures are checked over the required raw body, and acknowledgement follows durable receipt. Persist necessary event facts without copying unnecessary provider payloads into logs or reports. Payment fields stay with hosted Checkout. Implementation references: [Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment) and [webhooks](https://docs.stripe.com/webhooks).

**Acceptance coverage:** A01–A05, A29–A30, A32.

## WF-02: checklist, helper access, and submission

**Trigger and preconditions.** A purchaser or claimed adult helper opens a paid, usable entitlement. The market-approved adult-authority/permission gate precedes child details. Email OTP or payment alone is not parental-consent evidence. Helpers cannot inspect billing, change ownership, or authorize financial refunds.

**Durable records and steps.** Autosave validated drafts with optimistic versions and accurate saved/unsaved status. A purchaser can create or revoke a hashed, narrowly scoped invitation. Claiming uses an explicit state-changing request; previews and GET requests do not consume it. Review displays the family summary, proposed package, and production rule before submission.

Submission checks authority status, current draft version, child/input limits, available entitlement, and budget. A guarded transaction freezes one immutable revision, uses server time for `submitted_at` and `deadline_at`, reserves its work, and inserts the matching outbox action. Repeated identical submission returns the accepted revision; a competing payload or stale version receives a recoverable conflict. The response shows actual durable preparation state.

**Success.** One accepted revision is queued, with a deterministic fulfillment instance identity. The adult can close the page. Unsubmitted purchases remain paid and resumable without a production timer.

**Failure and recovery.** Validation or authority failures leave the draft editable. A crash before commit accepts nothing; a crash after commit leaves a dispatch intent that the independent reconciler repairs. Revoked helpers lose access, including derived sessions. Draft-content expiry removes child data under policy while preserving the entitlement and fresh-personalization path.

**Cost and data boundaries.** No provider generation on draft save or submission retries. Inputs have per-field and total-size limits. Optional details can be skipped. No child mailbox, exact birth date, address, image upload, or child-facing input channel is added. Adult state changes enforce session authorization, CSRF protection, and Origin checks.

**Acceptance coverage:** A05–A11, A29, A33.

## WF-03: fulfillment, correction, and objective repair

**Trigger and preconditions.** An accepted revision has a committed dispatch action. The dispatcher claims that action and creates or finds its deterministic Workflow instance. The revision is paid, authorized, compatible with its recorded versions, and eligible for production. Re-dispatch never creates a new logical order or resets its deadline.

**Durable records and steps.** One Workflow definition handles initial production, an accepted customer correction, or an accepted objective repair according to the revision purpose. Step names and action identities remain stable for that definition version.

| Step boundary | Required work and checkpoint |
| --- | --- |
| Load revision | Read its immutable contract and current ledger state; checkpoint references only |
| Text generation | Claim the logical action and a shared provider lease; record the attempt; call the approved adapter with bounded inputs; persist validated structured output in designated private storage |
| Content validation | Check schema, names, child separation, personalization, length, allowed content, and supported characters; accept bounded repair or an approved equivalent-quality template fallback |
| Per-child rendering | Produce fixed-layout letter/certificate PDFs with supported fonts; persist immutable object versions and metadata |
| Per-child speech | Construct the approved short script and safe speech markup; synthesize the approved stock voice once; persist the MP3 and measured usage |
| Manifest validation | Check expected asset set, matching order/revision, sizes, MIME types, checksums, content checks, and authorized retrieval |
| Publication | Atomically publish the complete manifest, actual `ready_at`, reporting event, and notification intent; compare the actual time with the immutable deadline |

Rendering and speech use separately resumable steps. One unrelated service failure must not repeat already persisted successful provider work. Provider results are committed before their action is treated as complete. Recovery checks existing objects, action records, and provider references before reissuing work; object keys alone are not evidence of valid output.

```mermaid
flowchart TD
    Accepted[Accepted revision] --> Work[Durable production]
    Work --> Manifest{Complete manifest?}
    Manifest -->|Yes| Publish[Publish actual readiness]
    Manifest -->|No, retry permitted| Work
    Manifest -->|Terminal failure| Verify[Shared verifier]
    Scan[Independent deadline scan] --> Verify
    Publish -->|Late readiness| Verify
    Verify -->|Confirmed obligation| Refund[Refund ledger]
    Refund --> Stop[Stop new billable work]
```

**Success.** A complete revision is accessible through the adult portal and scoped presentation routes. Publication swaps a single active-manifest pointer. No partial or mixed-revision package is presented as ready. Email delivery remains independent.

For a customer correction, acceptance atomically consumes the included allowance and records a new immutable revision and separate deadline. The original package remains usable until the replacement is complete. A confirmed objective defect creates a repair revision and deadline without consuming that allowance. Neither path resets the initial delivery history or the original access-period anchor.

The verified-repair command clones the active immutable revision and leaves an unsubmitted customer draft intact. A source revision admits at most one automatic repair. Admission checks the configured full repair cost bound, remaining order budget, original access expiry, current financial/content state, and the absence of active or uncertain work. A repair cannot replace an existing refund obligation. If a verified defect cannot be repaired, refund admission rechecks the same active revision and deletion generation so a concurrent correction or erasure cannot manufacture a service-failure refund.

**Failure and recovery.** Explicit retry, timeout, and backoff policies fit inside the remaining deadline and work budget. An unknown provider result is recorded and reconciled where possible; a repeat is not assumed free. Invalid output receives only the bounded approved repair/fallback path. A stuck, missing, or errored Workflow is detected independently from ledger age, leases, and instance status. Recovery resumes eligible missing effects; a general rerun-all action is excluded.

Provider admission distinguishes temporary shared-capacity pressure from exhausted cost/attempt budgets, missing configuration, stopped work, and uncertain earlier effects. Errored execution may restart under a durable per-revision cap only when no provider attempt is in flight or unknown. An ambiguous restart is reconciled through instance state before another restart claim.

Deadline expiry or a confirmed terminal defect invokes WF-05. Publication after expiry records the actual late time and cannot erase the obligation. If refund eligibility already stopped work, only completion from already in-flight effects may supply goodwill output; missing assets do not authorize new paid calls. Workflow termination is a control action, not proof that a provider cancelled a request.

**Cost and data boundaries.** Finite children, correction allowance, attempts, output lengths, and aggregate provider concurrency are enforced durably. A per-instance limit alone is insufficient for account-wide quotas. Viewing, downloads, replay, status reads, and email resends reuse stored assets. Models have no financial tools, browsing, or cross-order access. Customer links are not fetched. Generated output is untrusted, escaped, and validated. Secrets for payment, generation, and mail are absent from the viewer deployment.

Workflow retry settings are explicit rather than inherited without review. Cloudflare's [retry API](https://developers.cloudflare.com/workflows/build/sleeping-and-retrying/) and [idempotency guidance](https://developers.cloudflare.com/workflows/build/rules-of-workflows/) define platform behavior; the application ledger enforces budget, eligibility, and financial guarantees.

**Acceptance coverage:** A10–A16, A20–A23.

## WF-04: notifications and bounded reminders

**Trigger and preconditions.** Paid-access, readiness, refund-status, invitation, or authenticated resend actions create an outbox entry. Scheduled due-action processing selects unfinished-checklist reminders. Recipient, template, scope, opt-out, suppression status, and message purpose are verified before each attempt.

**Durable records and steps.** Claim the stable message identity; recheck whether it remains useful; send through the transactional adapter; record provider reference and known or unknown result. Signed delivery events update the inbox and message state. Initial access mail and at most two incomplete-checklist reminders, proposed at days one and seven, have distinct identities. A later submission or reminder opt-out suppresses remaining reminders. A delayed scan does not send an accumulated burst.

Draft-retention warnings bind the observed draft version; a fresh save invalidates an older deletion decision. One access-expiry warning uses the original readiness/access anchor, including when a replacement revision exists. Unknown send outcomes remain reconcilable even after the new-send attempt cap is reached. A verified bounce suppresses future messages to the affected adult contact until authenticated, verified contact recovery clears it.

**Success.** Actual accepted/delivered/bounced state is recorded, and portal access remains available independently. A reminder describes an outstanding paid entitlement without implying expiry. Manual resend is authenticated, throttled, and reuses existing assets.

**Failure and recovery.** Retry known transient failures within a message-specific cap. Reconcile uncertain send outcomes where supported before repeating. Suppress permanent bounces and provide authenticated contact recovery; repeated bounce never starts regeneration or creates a delivery refund by itself. A private exception appears if critical access or financial notices cannot be delivered.

**Cost and data boundaries.** No sleeping per-order Workflow is needed for day-one/day-seven reminders. Messages contain neutral status, a safe adult-portal entry point, and necessary financial information only. Child details, letter contents, raw viewer tokens, open tracking, and click tracking are excluded. Copyable helper invitations remain the default sharing path; automatic outreach requires explicit recipient intent.

**Acceptance coverage:** A06, A19, A21, A31–A32.

## WF-05: independent verification and refund reconciliation

**Trigger and preconditions.** Scheduled indexed scans select overdue submissions, stale dispatch/work, unresolved refunds, and payment inconsistencies. An authenticated purchaser can request a delivery check using the same verifier. A supplied order ID identifies the record but does not authorize financial action. Helpers receive only their permitted support scope.

**Durable records and steps.** Read verified payment, immutable policy and revision deadlines, actual readiness/manifest/access evidence, prior credits, and dispute state. An unfinished checklist is a normal paid obligation. A temporary missing diagnostic record is not service-failure proof. A late complete manifest is still a missed deadline.

If objective policy conditions establish an owed refund, atomically create the unique permanent order-level obligation, record reason/evidence, stop new billable production, and enqueue financial execution. Use integer minor units, original currency/payment, and the remaining refundable balance. The financial adapter reconciles provider state, claims the obligation, and calls Stripe with the durable action key. Provider responses and verified events update requested, pending, succeeded, or failed status; request acceptance never means completed refund.

```mermaid
flowchart TD
    Check[Scheduled or authenticated check] --> Evidence{Confirmed refund obligation?}
    Evidence -->|No| Status[Return actual status]
    Evidence -->|Yes| Ledger[Persist unique obligation]
    Ledger --> Credit{Prior credit or dispute?}
    Credit -->|Yes or uncertain| Reconcile[Reconcile external state]
    Credit -->|Clear| Request[Submit refund action]
    Request --> Outcome{Known result?}
    Outcome -->|No| Reconcile
    Outcome -->|Yes| Record[Record actual refund state]
    Reconcile --> Record
```

**Success.** One logical full-refund obligation is resolved against the original payment without excess or duplicate credit. Later checks return its current state. Late readiness cannot delete it. A valid legal cancellation request uses its own authority/policy decision and joins the same controlled financial ledger after acceptance.

**Failure and recovery.** Unknown Stripe outcomes are reconciled using the payment, known refund reference, and durable intent before another money-moving call. Permanent uniqueness remains necessary after the provider idempotency window expires. Pending, failed, or disputed actions remain visible and retain their recovery obligation. Concurrent disputes follow a dedicated financial exception path before competing credits. Refund execution failures raise a focused operator alert.

Signed refund/dispute events are reconciliation hints, including when no local refund obligation exists. The supervisor verifies cumulative external credits before further automatic financial execution. Positive external credits stop new production; partial credits require review and cannot silently authorize another full refund. Full credit is a terminal credit state without inventing a second provider refund reference. Any delivery obligation already owed before that credit remains in the audit trail; reporting uses the remaining outstanding balance.

The scheduled supervisor also repairs missing outbox dispatch, expired claims, accepted revisions without execution, unknown provider actions, and still-payable checkout reservations. Each pass has a lease, bounded indexed page, continuation cursor, and heartbeat. Overlapping runs cannot claim the same action simultaneously. Missing-heartbeat monitoring operates outside the application; a hosting outage can delay execution without cancelling owed refunds.

**Cost and data boundaries.** Checks read small indexed records and manifest metadata before fetching narrowly required evidence. They do not regenerate assets, scan unrestricted logs, or ask a model to decide refunds. Traces use opaque diagnostic references; the ledger stores the unsampled decision. The polling cadence and page sizes must be measured against deadline-detection requirements and database costs before release. References: [Stripe refunds](https://docs.stripe.com/refunds) and [idempotent requests](https://docs.stripe.com/api/idempotent_requests).

**Acceptance coverage:** A11–A12, A16–A18, A22–A25, A30.

## WF-06: retention, revocation, and restore

**Trigger and preconditions.** Scheduled expiry, a verified rights request, or an authorized account action selects a defined deletion scope. Restoration is an operator-controlled recovery procedure. Financial/entitlement retention is evaluated separately from child content.

**Durable records and steps.** Record minimal deletion intent outside the D1 snapshot recovery boundary before deleting. A private R2 audit prefix is the proposed store. Use opaque IDs, scope, cutoff, and progress; do not copy deleted family content into the manifest. Advance a durable deletion/revocation generation that production checks when claiming work and when committing or publishing results. Apply revocation, remove eligible database payloads and private artifacts, handle abandoned outputs and relevant Workflow/provider copies, then mark completion. Interrupted steps resume the same deletion intent.

The current policy baseline removes inactive draft child details after 90 days with advance adult notice while preserving the paid entitlement. Completed content expires 90 days after initial readiness; correction does not reset that anchor. Never-ready failed/partial content is removed within seven days of the terminal fulfillment decision, even when a refund remains pending. Financial records follow their separately justified schedule.

Customer-requested erasure records cancellation when the deletion intent is accepted, rather than when object cleanup eventually finishes. Erasure initiated strictly before the production deadline does not itself become a delivery-guarantee failure. An already missed deadline remains owed; erasure at the exact deadline cannot erase an obligation discovered after that boundary. Statutory cancellation is a separate verified policy decision. A never-submitted paid purchase uses draft erasure so its entitlement remains resumable.

**Success.** Disclosed child-content and access expiry is enforced across storage and derived sessions. A valid paid unfinished entitlement still permits fresh personalization. The external deletion manifest outlives the possible restore horizon with a documented margin.

**Failure and recovery.** Deletion failures remain queued with explicit progress and escalation; they cannot be reported complete after only removing the active database row. Generation/rendering already in flight may create a late object after the first deletion pass. Results with an obsolete generation remain inaccessible and are swept before deletion is declared complete; the supervisor continues to reconcile unresolved late attempts. On restore, freeze mutations and restrict access; reconcile Stripe money and object versions; advance session/capability epochs and invalidate restored OTPs; reapply subsequent deletions; resume only verified missing effects. Reopen only after invariants and heartbeat checks pass. A restored refund record cannot authorize another credit, and restored revocations or deleted data cannot become visible.

Private stage receipts remain inaccessible while uncertain object-producing attempts are reconciled, because deleting the only receipt can destroy the proof needed to resolve already-billed work. Once all such attempts are resolved, deletion sweeps the entire order prefix, including working objects, in bounded pages. A blocked deletion raises an exception; it is not reported as completed or as a met retention deadline. External tombstones include draft version where applicable, and restore must not erase a newer draft under an older intent. Recovery stays frozen until external financial completeness and global authority invalidation are proved.

**Cost and data boundaries.** Retention uses indexed dates and bounded object batches. No per-order Workflow sleeps for the entire access period. Backup/provider retention mechanisms and deletion limitations require evidence before promises are published. See [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) and the [restore procedure](operations.md#restore-and-deletion-safety).

**Acceptance coverage:** A07, A21, A25–A26, A33–A34. A26/A34 evidence includes deletion racing with an already-running provider or rendering action, with no revived content or prematurely completed deletion.

## WF-07: redacted reports and focused alerts

**Trigger and preconditions.** A scheduled daily run aggregates committed events through a recorded watermark. Critical privacy, payment, refund, or fulfillment-health events can create immediate alerts. Report destinations and operator access are configured explicitly.

**Durable records and steps.** Compute a versioned aggregate from durable payment/submission/readiness/refund events and measured provider usage. Include paid unfinished obligations, reserved production cost, pending refund cash, disputes, and exceptions. Upsert the same period/version on rerun, retain the watermark and calculation version, and create one report-message intent. Later reconciled events produce an identified revision rather than a hidden change or duplicate amount.

The local aggregate uses a content hash to deduplicate concurrent equivalent snapshots and appends changed versions. UTC-day payment/refund/readiness/provider-usage flows are separate from current credit balances, notification status, disputes, and obligations. Unknown actual provider costs retain their upper-bound reservation. The [cost journal](../src/operations/costs.ts) records integer USD expenses with immutable entry identities, opaque evidence references, and atomic operator audits. Each daily processor-fee, infrastructure, acquisition, and other-cost category needs explicit completeness attestation; new entries invalidate an older attestation. An absent category is distinct from an explicitly evidenced zero. Cash contribution is calculated only with reconciled categories, known provider costs, supported currency flows, and no outstanding financial reconciliation. It does not claim earned revenue or profit. Missing tax, labor, or visitor denominators remain disclosed rather than inferred.

**Success.** The report separates collected cash, completed refunds, earned revenue treatment, eventual fulfillment obligations, measured production cost, allocated infrastructure, and acquisition spend. It shows on-time readiness, latency, backlog age, provider failures, reminder/bounce outcomes, and supervisor health. Immediate alerts identify a necessary operator action; routine recoveries remain in the daily report.

**Failure and recovery.** Incomplete input or failed aggregation produces a stale/partial report status and a recoverable checkpoint. Missing telemetry cannot remove an order from the financial totals. A failed report email is retried under WF-04 without recomputing production. External monitoring detects absent report/heartbeat activity when the application cannot alert itself.

**Cost and data boundaries.** Reports contain aggregate totals and redacted exception references. OTel uses bounded stage/status/provider metric labels; order/revision IDs appear only in protected diagnostic contexts. Names, emails, child text/audio, OTPs, cookies, and full private URLs are excluded. Successful traces can be sampled; financial events remain durable. Optional adult-entered source/promo information and aggregate ad spending support limited acquisition analysis. Exact visitor conversion is not reported without a valid measured denominator; advertising click estimates are labeled separately.

**Acceptance coverage:** A24, A27, A31, A34.

## First synthetic vertical slice

The first executable milestone exercises the same domain contracts through local adapters with **no paid provider calls, live payment, outbound email, real family data, or cloud provisioning**. Runtime emulation and fixtures are development evidence, not proof of production provider behavior, final content quality, or advertised latency.

| Component | Initial implementation |
| --- | --- |
| Payment | Local signed-event fixture adapter, deterministic checkout references, replay/reordering and unknown-result controls |
| Identity and email | Two synthetic purchasers and a scoped helper; local captured OTP/mail adapter with expiry and concurrency behavior |
| State and storage | Local D1/R2 equivalents using the intended migrations, constraints, private-object layout, and manifest schema |
| Workflow | Local durable runtime where supported; deterministic dispatcher and controlled failure points around persistence/external boundaries |
| Text, PDF, and speech | Reviewed synthetic structured output, deterministic fixture PDFs/MP3s, explicit usage records, and configurable malformed/missing outputs |
| Supervisor | Manually advanced test clock and invocable scheduled-pass handler using production selection/lease logic |
| Refund | Fake financial adapter with requested, pending, succeeded, failed, and unknown outcomes plus permanent deduplication evidence |

One scenario pays, closes the browser, recovers only the correct order, saves and submits the checklist, completes a four-child manifest, accesses the private presentation, and publishes a replacement revision without mixing assets. Another accepted revision misses its deadline and produces one reconciled fake refund.

The first slice must also demonstrate:

1. Unpaid requests make no generation calls; duplicate payment and submission events create one logical result.
2. A committed revision survives a crash before dispatch; a separate supervisor starts or finds its intended execution.
3. A provider timeout after acceptance records an unknown outcome and follows the bounded reconciliation path.
4. A missing audio/PDF keeps the package incomplete; proactive and customer-triggered checks racing together create one refund obligation.
5. Late in-flight completion preserves the obligation and starts no additional billable work.
6. An unrelated purchaser, revoked helper, or viewer cannot reach billing, another order, or protected assets, including range/HEAD requests.
7. Advancing time on an unfinished purchase caps reminders and preserves the entitlement without a production deadline or inactivity refund.

Evidence should include the resulting ledger rows, logical provider-call counts, manifest checks, actual refund lifecycle, and redacted execution output. Acceptance scenarios remain **not run** until the corresponding behavior has been executed and recorded against a revision.

## Implementation sequence

| Order | Work package | Exit evidence |
| --- | --- | --- |
| 1 | Contract schemas, independent state axes, migrations, durable effect identities, fake adapters, and deterministic clock | Concurrent/duplicate transitions preserve invariants; no provider credentials required |
| 2 | Synthetic vertical slice spanning WF-01, WF-02, WF-03, and WF-05 | Complete and failed packages reach the correct durable outcomes under injected crashes |
| 3 | Runtime, authentication, fonts/rendering, and provider/privacy spikes | Actual platform limits, atomicity, data controls, output quality, and maximum-size timing measured with synthetic data |
| 4 | Production-shaped checkout, adult/helper/viewer access, bounded notifications | Payment/access, sharing, and browser/network acceptance evidence |
| 5 | Real production adapters, correction, shared capacity, and durable cost accounting | Complete manifests and repeatable quality/latency/cost evidence without uncontrolled retries |
| 6 | Independent supervisor, refund adapter, retention, restore, and redacted reports | Money races, unknown outcomes, deletion/restore, heartbeat failure, and report reconciliation demonstrated |
| 7 | Controlled release gates | All mandatory A01–A35 evidence, applicable policies, account settings, operational ownership, and funded admission limits resolved |

The synthetic refund and supervisor paths arrive early because they shape the data model. Real financial execution and scheduled operations are enabled only after their adapter and recovery evidence is complete. Repository CI validates source changes; it does not execute these business workflows or activate a production schedule.

## Related documents

- [Product requirements](product.md)
- [Architecture](architecture.md)
- [Data model and API contracts](data-and-api.md)
- [Operations and refunds](operations.md)
- [Privacy and security](privacy-and-security.md)
- [Implementation plan](implementation-plan.md)
- [Acceptance criteria](acceptance-criteria.md)

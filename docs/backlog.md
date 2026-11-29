# Implementation backlog

Status: **published product implementation; release evidence outstanding**. [Commit b40234d](https://github.com/mayc2/santa-family-package/commit/b40234dc14d79858c8764c06ee44c70715fcc669) passed [validation](https://github.com/mayc2/santa-family-package/actions/runs/46204408093): 337 application tests, 25 Python workflow/release tests, and 76 HTTP assertions across both local Workers, plus type checks, repository validation, and dry builds. The application covers purchase, identity, checklist, production, presentation, financial reconciliation, deletion, and reporting with synthetic evidence. **Six of the 20 tasks are closed: T01, T03, T05, T06, T09 and T12.** The 14 open tasks retain their specific implementation, business, provider, staging, release, or paid-pilot requirements. The [implementation status and A01–A35 evidence map](implementation-status.md) records the remaining gaps. Graphical browser and transcript verification remain outstanding; this passing run does not cover unverified follow-up changes.

The [workflow contracts](workflows.md), [implementation evidence](implementation-status.md), and [deployment guide](deployment.md) accompany this backlog. The first release contains one prepaid family package. No task introduces child mailboxes/accounts, physical mail, video, new pricing tiers, advertising trackers, or an always-on infrastructure stack. Existing [accepted requirements](decisions.md) remain binding; proposed price, family size, deadlines, and retention values require the recorded decisions and evidence.

## How to use the backlog

Stable IDs remain valid if GitHub issue numbers change. Dependencies name implementation prerequisites, while the execution boundary identifies external decisions or setup still required. **T03 is a required foundation before customer features: executable workflows, the synthetic test harness, and tested application telemetry redaction and approved trace propagation must exist first.** Captured local spans and log sinks do not certify every native platform field or a deployed export destination. Each feature adds focused boundary tests and safe telemetry alongside its implementation; neither is deferred to a final hardening task. T04 is a local compatibility task, not an account-approval gate. T05 can start directly after T03, and T11 uses fixture adapters after local compatibility evidence. Real provider certification, approved data settings, quality, quotas, and measured delivery cost/time are mandatory at T19 before release. P0 protects the critical path, financial/access invariants, or release gates. P1 is required supporting first-release work that can follow those foundations; it is not permission to omit the task at launch.

All implementation can begin with synthetic records, controlled clocks, and fixture providers. A simulated legal/authority or provider configuration must remain explicitly disabled for real data. Passing local tests does not authorize a production deployment, paid API benchmark, new account, domain purchase, live sales, or advertising spend.

Task status distinguishes local implementation from required external evidence; the detailed done checkboxes remain the full task acceptance list, not a line-by-line source inventory. Tasks move from planned to ready when their dependencies and relevant execution prerequisites are satisfied. Implementation completion requires the task's done criteria and appropriate evidence. Live release separately requires all mandatory acceptance scenarios and gates; closing an issue alone does not open sales.

A local implementation issue may close after its exact candidate passes CI and its listed boundaries have recorded evidence. That closure must retain links to the outstanding T17–T19 deployed acceptance work. A task whose own criteria require an actual decision, browser exercise, configured provider, operating destination, deployment, restore or pilot remains open until that evidence exists. Neither a source file nor a synthetic approval flag satisfies those criteria.

## Remaining parallel work

- **Candidate verification:** Record the new implementation commit, run the complete CI suite and dry builds, and close only tasks whose actual local completion criteria are met.
- **Business/privacy/provider decisions:** Complete T02 records and approved provider/account configuration while retaining synthetic-only development. No legal or account approval is inferred from a configured fixture.
- **Operating gaps:** Exercise the implemented operator identity/action boundary, shared objective-defect verifier, cost journal and alert delivery in the approved environment. Supply actual issuer/MFA evidence, reviewed operating settings and reconciled expense data identified in the status map.
- **Staging and release evidence:** Execute T17–T19 browser/privacy, provider quality/cost, peak-load, monitor, incident and restore checks before T20. A local HTTP smoke does not replace graphical browser/accessibility evidence.

Business and legal work in T02 can continue alongside synthetic development. It blocks affected live behavior and the release gate; it does not unnecessarily block coding with artificial fixtures. Actual provider calls require approved accounts, effective data settings where applicable, and a bounded test budget.

## Task index

| ID | Task | Priority | Dependencies | Current implementation state |
| --- | --- | --- | --- | --- |
| [T01 / #1](https://github.com/mayc2/santa-family-package/issues/1) | Add repository validation | P0 | None | Closed; current published validation passed. |
| [T02 / #2](https://github.com/mayc2/santa-family-package/issues/2) | Resolve the offer, market, privacy, and operating decisions | P0 | None | Open; business/legal/provider records outstanding. |
| [T03 / #3](https://github.com/mayc2/santa-family-package/issues/3) | Establish workflows, tests, and OpenTelemetry before customer features | P0 | [T01 / #1](https://github.com/mayc2/santa-family-package/issues/1) | Closed; workflow, test and application telemetry foundation verified. |
| [T04 / #4](https://github.com/mayc2/santa-family-package/issues/4) | Prove local runtime, auth, rendering, and provider-adapter compatibility | P0 | [T03 / #3](https://github.com/mayc2/santa-family-package/issues/3) | Local runtime/adapters tested; complete maximum-fixture evidence pending. |
| [T05 / #5](https://github.com/mayc2/santa-family-package/issues/5) | Implement the durable order, revision, and action ledger | P0 | [T03 / #3](https://github.com/mayc2/santa-family-package/issues/3) | Closed; durable ledger and concurrency evidence verified. |
| [T06 / #6](https://github.com/mayc2/santa-family-package/issues/6) | Implement adult OTP and purchaser, helper, viewer, and operator scopes | P0 | T04, T05 | Closed for identity scopes and configured JWT verifier; actual MFA deployment remains a release requirement. |
| [T07 / #7](https://github.com/mayc2/santa-family-package/issues/7) | Build Checkout, payment reconciliation, and resumable paid access | P0 | T05, T06 | Configured payment/access code and fixtures implemented; real Stripe exercise pending. |
| [T08 / #8](https://github.com/mayc2/santa-family-package/issues/8) | Build the helper checklist, adult handoff, and atomic submission | P0 | T06, T07 | Checklist/handoff/authority/submit implemented; legal/browser evidence pending. |
| [T09 / #9](https://github.com/mayc2/santa-family-package/issues/9) | Enforce admission, shared concurrency, and spending controls | P0 | T05, T06, T07 | Closed for capacity, budgets and audited controls; measured staging thresholds remain required. |
| [T10 / #10](https://github.com/mayc2/santa-family-package/issues/10) | Build private package storage, adult review, and the Santa viewer | P0 | T05, T06 | Open; private access implemented; authenticated transcripts and browser evidence pending. |
| [T11 / #11](https://github.com/mayc2/santa-family-package/issues/11) | Implement durable package generation and verified publication | P0 | T04, T08, T09, T10 | Open; native Workflow and artifacts implemented; authenticated pre-publication access and provider evidence pending. |
| [T12 / #12](https://github.com/mayc2/santa-family-package/issues/12) | Add customer corrections and objective defect repair | P1 | [T11 / #11](https://github.com/mayc2/santa-family-package/issues/11) | Closed; corrections and objective-defect repair verified. |
| [T13 / #13](https://github.com/mayc2/santa-family-package/issues/13) | Add transactional notifications and bounded setup reminders | P1 | T07, T08, T11 | Outbox/reminders/delivery-event handling implemented; real sender evidence pending. |
| [T14 / #14](https://github.com/mayc2/santa-family-package/issues/14) | Implement the shared delivery verifier and refund reconciliation | P0 | T07, T09, T11, T12 | Ledger verifier/refund reconciliation implemented; full release evidence pending. |
| [T15 / #15](https://github.com/mayc2/santa-family-package/issues/15) | Implement retention, deletion, and authenticated rights handling | P0 | T06, T08, T10, T12 | Core deletion/rights routes implemented; statutory/provider process partial. |
| [T16 / #16](https://github.com/mayc2/santa-family-package/issues/16) | Add operating reports, alerts, and exception views | P1 | T07, T09, T11, T13, T14 | Reports, evidenced cost journal, and exceptions implemented; actual data/destinations pending. |
| [T17 / #17](https://github.com/mayc2/santa-family-package/issues/17) | Create isolated staging deployment and protected release workflows | P0 | T01, T03, T14, T15, T16 | Paused-cutover/evidence/monitor scaffolds implemented; staging/protections/activation not executed. |
| [T18 / #18](https://github.com/mayc2/santa-family-package/issues/18) | Prove restore safety and rehearse incidents | P0 | T14, T15, T16, T17 | Recovery core tests; deployed restore/incident evidence pending. |
| [T19 / #19](https://github.com/mayc2/santa-family-package/issues/19) | Complete release evidence and validate the delivery promise | P0 | T02, T04, T12, T13, T14, T15, T16, T18 | Blocked for release until all actual evidence passes. |
| [T20 / #20](https://github.com/mayc2/santa-family-package/issues/20) | Open and evaluate a capped paid pilot | P1 | [T19 / #19](https://github.com/mayc2/santa-family-package/issues/19) | Not started; no live sales or advertising spend. |

## Task details

### T01: Add repository validation

**Tracking:** [#1](https://github.com/mayc2/santa-family-package/issues/1)

**Status:** Closed; published implementation passed the current validation workflow. **Priority:** P0. **Dependencies:** None.

**Execution boundary:** Local implementation is available; a successful GitHub run is required before closure.

Add a reproducible local repository validator and a minimal-permission GitHub Actions workflow for the documentation and Office artifacts actually present. Application tests belong to T03; deployment workflows remain separate work.

**Done when:**

- [x] Local Markdown file links and anchors resolve against the repository contents.
- [x] Office ZIP contents and XML are readable, required package parts exist, and workbook cached error cells are detected.
- [x] Selected operational paths are excluded from public project content; the checks describe their actual coverage without claiming complete secret scanning.
- [x] A real minimal-permission GitHub Actions run invokes the documented validation command successfully; product acceptance and workflow-YAML validation are not claimed by the local document checks.

**Acceptance coverage:** None directly; this task supports later acceptance evidence.

**References:** [Implementation plan](implementation-plan.md) · [Acceptance criteria](acceptance-criteria.md) · [Privacy and security](privacy-and-security.md)

### T02: Resolve the offer, market, privacy, and operating decisions

**Tracking:** [#2](https://github.com/mayc2/santa-family-package/issues/2)

**Status:** Open; actual business, privacy, provider, and operating decisions are outstanding. **Priority:** P0. **Dependencies:** None.

**Execution boundary:** Decision work can start now; completion requires business, legal, and provider records.

Resolve G01, G02, and the commercial/contractual parts of G03 and G07. Record the selling entity, launch markets, offer, authority method, processor register, rights obligations, experimental-loss budget, and responsible operator. Technical verification remains in T04 and T19.

**Done when:**

- [ ] A versioned offer records price, family limit, formats, language, correction allowance, access period, and conditional delivery promise; proposed defaults are not silently treated as approved.
- [ ] The actual child-service assessment, lawful bases, required parental-authority method, DPIA outcome where applicable, cancellation/early-supply rules, and generated-content disclosures are recorded.
- [ ] Approved provider entities, agreements, transfer routes, required account settings, font/voice rights, domain rights, and adult transactional-email identity are recorded without exposing private account evidence.
- [ ] Funding for every paid unfinished entitlement, refund liquidity, learning-loss ceiling, exception ownership, and sales-pause conditions are approved; live sales and personal-data processing remain disabled until all applicable gates pass.

**Acceptance coverage:** A33, A35

**References:** [Decisions](decisions.md) · [Product](product.md) · [Privacy and security](privacy-and-security.md) · [Economics](economics.md)

### T03: Establish workflows, tests, and OpenTelemetry before customer features

**Tracking:** [#3](https://github.com/mayc2/santa-family-package/issues/3)

**Status:** Closed for the workflow, testing and application telemetry foundation. Actual deployed telemetry inventory remains a release requirement. **Priority:** P0. **Dependencies:** T01.

**Execution boundary:** Local workflow/test/telemetry foundation with synthetic fixtures and captured native-span/log-sink tests; no paid calls, external telemetry destination, or live customer data.

Establish the executable development foundation before customer features: local runtime/configuration boundaries, CI, deterministic synthetic fixtures, meaningful boundary tests, and Cloudflare-native, OpenTelemetry-compatible instrumentation with approved propagation helpers and redaction. Feature work adds evidence and telemetry from its first implementation. Actual distributed propagation and export inventory remain staging verification requirements.

**Done when:**

- [x] A documented local validation command and CI run the real test harness, type/static checks applicable to the implemented source, and repository checks. Synthetic fixtures and replaceable clock/provider interfaces support success, duplicate, timeout, crash, and deadline scenarios before customer features.
- [x] Captured native-span/log-sink tests verify span lifecycle, approved propagation helpers, useful error/status context, and safe diagnostic fields. Telemetry failure cannot alter durable business or money outcomes. Local tests do not certify actual distributed propagation or external export; those require the staging inventory and evidence.
- [x] Allowlisted attributes and bounded metric labels exclude child content, emails, credentials, OTPs, bearer capabilities, private URLs, and arbitrary exception payloads. Synthetic sentinel tests prove redaction and fail on leakage; trace context grants no authorization.
- [x] Local/staging/production configuration is explicit and fails closed on missing prerequisites; adult/viewer entry-point and provider interfaces preserve least-privilege boundaries. A synthetic end-to-end workflow test proves state, trace, and failure evidence together before paid feature work.

**Acceptance coverage:** A10, A11, A24, A27, A29, A31

**References:** [Workflow contracts](workflows.md) · [Architecture](architecture.md) · [Implementation plan](implementation-plan.md) · [Privacy and security](privacy-and-security.md)

### T04: Prove local runtime, auth, rendering, and provider-adapter compatibility

**Tracking:** [#4](https://github.com/mayc2/santa-family-package/issues/4)

**Status:** Local runtime and adapter checks are implemented; complete maximum-fixture memory/audio evidence remains pending. Actual provider certification is separately required at T19. **Priority:** P0. **Dependencies:** T03.

**Execution boundary:** Local runtime and fixture adapters only; actual provider certification and measured account quotas remain T19 prerequisites.

Run finite local synthetic spikes for the selected Worker runtime, D1 atomicity, the proposed OTP adapter, request signing, fixed-layout PDF rendering, and fixture text/speech adapters. Define the real-account certification procedure; passing this task does not certify production providers or a delivery promise.

**Done when:**

- [ ] Local selected-runtime checks cover concurrent D1 claims, guarded update/outbox behavior, OTP hashing/atomic consumption, and shared throttling; incompatible adapters have a recorded replacement.
- [ ] Maximum-size synthetic fixtures exercise embedded fonts, Unicode, layout bounds, safe markup, memory use, and stored audio playback; simulated provider latency or audio is identified as a fixture rather than a live quality/performance measurement.
- [ ] Provider adapters support signed-request contract tests, malformed responses, timeout-after-acceptance, unknown outcomes, and bounded repeat costs without requiring paid calls.
- [ ] The certification checklist defines actual account/model/region retention, disabled content logging, effective speech improvement opt-out, voice quality, email tracking, provider quotas, measured cost/latency, and fallback quality checks. Uncertified personal-data paths remain disabled until T19.
- [ ] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A10, A12, A13, A15, A23, A32, A33

**References:** [Implementation plan](implementation-plan.md) · [Architecture](architecture.md) · [Decision register](decisions.md) · [Privacy and security](privacy-and-security.md)

### T05: Implement the durable order, revision, and action ledger

**Tracking:** [#5](https://github.com/mayc2/santa-family-package/issues/5)

**Status:** Closed for the durable ledger implementation and synthetic boundary evidence. Deployed migration/recovery evidence remains under T17–T19. **Priority:** P0. **Dependencies:** T03.

**Execution boundary:** Synthetic implementation after T03; local database atomicity evidence is part of this task and does not wait for real provider accounts.

Add migrations and domain transitions for independent payment, personalization, fulfillment, and refund states; policy snapshots; reservations; immutable revisions; manifests; attempts; inbox/outbox; capabilities; and permanent financial actions.

**Done when:**

- [x] Local D1 concurrency tests prove that database constraints and guarded transitions prevent duplicate orders, accepted revisions, outbox actions, and order-level refund obligations under competing callers.
- [x] Money uses integer minor units, policy versions remain immutable, and submitted/deadline/ready timestamps cannot be reset by retry or correction.
- [x] A failed conditional state update cannot insert its outbox action; accepted work survives a crash between commit and dispatch.
- [x] Repository methods support indexed reconciliation, bounded leases, unknown provider outcomes, and minimal audit records without copying child content into event history.
- [x] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A02, A09, A11, A16, A17, A30

**References:** [Data and api](data-and-api.md) · [Architecture](architecture.md) · [Implementation plan](implementation-plan.md)

### T06: Implement adult OTP and purchaser, helper, viewer, and operator scopes

**Tracking:** [#6](https://github.com/mayc2/santa-family-package/issues/6)

**Status:** Closed for customer identity/scopes and the configured JWT/MFA assertion adapter. Actual issuer/MFA deployment, mailbox delivery and settings remain release requirements. **Priority:** P0. **Dependencies:** T04, T05.

**Execution boundary:** Synthetic identity flows now; approved mail delivery and operator identity are needed for deployment.

Implement mailbox verification, scoped sessions and capabilities, order-level authorization, CSRF/Origin protection, revocation, recovery, and separate MFA-protected operator access using the proven adapter.

**Done when:**

- [x] OTP secrets are hashed, expire, and are consumed atomically; concurrent attempts and resends cannot bypass shared identity/IP/global limits.
- [x] Two unrelated purchasers, a helper, and a viewer cannot cross order boundaries or acquire operator privileges through direct API requests.
- [x] Host-only secure sessions, explicit expiry, purpose-bound hashed capabilities, and revocation epochs are enforced; GET previews do not consume invitations.
- [x] An order ID or supplied email cannot change ownership, recover another account, or authorize money movement; verified mailbox control is not represented as parental authority.
- [x] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A03, A04, A08, A20, A29, A32

**References:** [Data and api](data-and-api.md) · [Privacy and security](privacy-and-security.md) · [Product](product.md)

### T07: Build Checkout, payment reconciliation, and resumable paid access

**Tracking:** [#7](https://github.com/mayc2/santa-family-package/issues/7)

**Status:** Configured Stripe and paid-access code implemented with synthetic HTTP fixtures; actual test-account evidence remains pending. **Priority:** P0. **Dependencies:** T05, T06.

**Execution boundary:** Actual adapter code is exercised with injected synthetic HTTP fixtures. Approved Stripe test-account execution and live merchant activation remain separate gates.

Create hosted Checkout from a server-owned offer, reserve admission before session creation, verify webhooks into the durable inbox, reconcile authoritative payment state, and grant access only to the newly purchased order on browser return.

**Done when:**

- [ ] Unpaid, failed, forged, or amount/currency/product-mismatched events cannot create fulfillment or call text/speech providers; replay and reordering produce one paid entitlement.
- [ ] Closing the browser or losing the redirect cannot lose payment or access; entering an existing purchaser email exposes no earlier orders.
- [ ] Purchase requires adult billing/contact details only; neither parent nor child recipient email is required.
- [ ] A payable session retains its reservation until provider-confirmed expiry/failure or one conversion to paid; crashes and unknown session-creation results reconcile without overselling.
- [ ] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A01, A02, A03, A04, A05, A30

**References:** [Product](product.md) · [Data and api](data-and-api.md) · [Operations](operations.md)

### T08: Build the helper checklist, adult handoff, and atomic submission

**Tracking:** [#8](https://github.com/mayc2/santa-family-package/issues/8)

**Status:** Checklist, helper handoff, authority evidence, and atomic submit implemented; legal method and browser evidence remain pending. **Priority:** P0. **Dependencies:** T06, T07.

**Execution boundary:** Synthetic workflow can proceed; real child fields stay gated by T02 and verified provider approval.

Create the mobile-friendly post-payment checklist, legally required authority gate, server-saved drafts, purchaser-created helper invitations, optimistic editing, and atomic submission with an immutable revision and outbox action.

**Done when:**

- [ ] The authority step precedes child details, and unresolved authority configuration fails closed; a grandparent can share setup without providing a recipient email at purchase.
- [ ] Drafts save server-side with visible conflicts and resume access; no child details persist in browser localStorage/IndexedDB.
- [ ] Preview GETs cannot consume invitations; concurrent claims, edits, and submissions produce one accepted revision/deadline with no helper billing/refund privileges.
- [ ] Unfinished paid checklists have no production timer, automatic inactivity refund, or entitlement expiry; bounded fields reject unsupported inputs before submission.
- [ ] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A05, A06, A08, A09, A10, A28, A33

**References:** [Product](product.md) · [Data and api](data-and-api.md) · [Privacy and security](privacy-and-security.md)

### T09: Enforce admission, shared concurrency, and spending controls

**Tracking:** [#9](https://github.com/mayc2/santa-family-package/issues/9)

**Status:** Closed for admission, concurrency, budgets and audited operator sales controls. Actual configured MFA, measured thresholds and staging exercises remain release requirements. **Priority:** P0. **Dependencies:** T05, T06, T07.

**Execution boundary:** Synthetic capacity/race tests now; real thresholds depend on T02, T04, and T19.

Implement global obligation accounting, durable shared provider leases, per-order generation and retry budgets, stop-new-work state, and a narrow operator sales-pause control. Keep active financial and abuse thresholds private.

**Done when:**

- [x] Admission includes all paid unfinished entitlements and still-payable Checkout sessions; concurrent payment and expiry events cannot double-convert or release capacity early.
- [x] Shared provider concurrency is enforced across workflow instances, including lease expiry and recovery; estimated and observed usage accounts for ambiguous billable outcomes.
- [x] Generation cannot start without entitlement and budget; refund eligibility stops new billable actions while accounting for already accepted work.
- [x] Pausing sales preserves existing access, paid fulfillment, retention, recovery, and refund execution; only verified operators can change controls, and every change is audited.
- [x] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A01, A12, A23, A29, A30

**References:** [Operations](operations.md) · [Architecture](architecture.md) · [Economics](economics.md)

### T10: Build private package storage, adult review, and the Santa viewer

**Tracking:** [#10](https://github.com/mayc2/santa-family-package/issues/10)

**Status:** Private adult/viewer asset paths implemented; browser, cache, mobile, and accessibility evidence remain pending. **Priority:** P0. **Dependencies:** T05, T06.

**Execution boundary:** Synthetic prebuilt artifacts can exercise all access paths before generation exists.

Implement private versioned R2 artifacts, manifest contracts, adult review/downloads, and the isolated presentation surface with revocable viewer access. Use generic previews and truthful required notices.

**Done when:**

- [ ] Every object GET, HEAD, range request, metadata lookup, and download checks order/revision scope, expiry, and revocation; personalized responses are private/no-store.
- [ ] The viewer bundle and bindings contain no billing, email, generation, helper, or operator capabilities; unrelated-family and altered-path tests deny access.
- [ ] Link exchange keeps bearer secrets and child details out of previews, referrers, third-party requests, and telemetry; derived sessions revoke with their parent capability.
- [ ] Stored synthetic PDFs/audio support keyboard, screen reader, mobile download, and tap-to-play behavior; viewing, replay, and downloads invoke no generation.
- [ ] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A14, A19, A20, A21, A28, A29, A31

**References:** [Architecture](architecture.md) · [Product](product.md) · [Privacy and security](privacy-and-security.md)

### T11: Implement durable package generation and verified publication

**Tracking:** [#11](https://github.com/mayc2/santa-family-package/issues/11)

**Status:** Durable local fulfillment implemented; actual provider quality, cost, timing, and staging evidence remain pending. **Priority:** P0. **Dependencies:** T04, T08, T09, T10.

**Execution boundary:** Synthetic end-to-end implementation uses fixture adapters and T04 local compatibility evidence; real provider runs require approved accounts and test budget, with certification reserved for T19.

Connect deterministic order/revision Workflows to bounded text, rendering, speech, storage, complete-manifest validation, and atomic publication. Repair missing dispatch independently from the request lifecycle.

**Done when:**

- [ ] Commit-before-dispatch crashes resume the same logical workflow; completed effects are reused, and unknown provider outcomes are explicit and bounded.
- [ ] Untrusted input/output cannot alter tools, recipients, permissions, payments, or refunds; schema, content, sibling separation, glyph, layout, and safe speech-markup checks pass.
- [ ] Every promised child artifact belongs to the accepted revision and passes content and authorized-access checks before one atomic ready transition records the actual readiness time.
- [ ] A fallback meets the same package promise or follows failure handling; late completion never backdates readiness or removes an existing refund obligation.
- [ ] Work claims and result commit/publication check a durable deletion generation. Results arriving after deletion cannot publish or revive access; late or orphaned outputs enter the deletion cleanup path.
- [ ] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A01, A10, A11, A12, A13, A14, A15, A16, A23, A26

**References:** [Architecture](architecture.md) · [Data and api](data-and-api.md) · [Operations](operations.md)

### T12: Add customer corrections and objective defect repair

**Tracking:** [#12](https://github.com/mayc2/santa-family-package/issues/12)

**Status:** Closed for corrections and objective-defect verification/repair. Real content quality and deployed release evidence remain outstanding. **Priority:** P1. **Dependencies:** T11.

**Execution boundary:** Synthetic revision and deadline scenarios.

Implement the proposed included correction allowance and a distinct objective-defect repair path, each using immutable replacement revisions and their own recorded deadlines.

**Done when:**

- [x] Customer correction eligibility follows the purchased policy version; a verified service defect does not consume the customer allowance.
- [x] The previous complete package remains usable while a replacement is built; one matching manifest replaces it only after all required checks pass.
- [x] Concurrent correction submissions cannot exceed the allowance or publish mixed revisions; the original submission/deadline history remains intact.
- [x] A missed accepted correction/repair deadline supplies durable evidence to the shared refund verifier; refunded orders cannot start unused billable corrections.
- [x] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A15, A16, A22

**References:** [Product](product.md) · [Data and api](data-and-api.md) · [Operations](operations.md)

### T13: Add transactional notifications and bounded setup reminders

**Tracking:** [#13](https://github.com/mayc2/santa-family-package/issues/13)

**Status:** Notification/reminder and signed delivery-event paths implemented; actual sender, tracking, and recovery evidence remain pending. **Priority:** P1. **Dependencies:** T07, T08, T11.

**Execution boundary:** Fixture transport now; verified sender domain and provider tracking configuration needed before sending.

Deliver neutral adult payment/access, readiness, incomplete-checklist, and access-expiry messages from a durable notification outbox. Add bounce handling, bounded resend, and authenticated recovery.

**Done when:**

- [ ] Email contains no child script, private bearer capability, or unnecessary child detail; open/click tracking is disabled and observed network behavior matches the register.
- [ ] Duplicate dispatch and resend use stored outputs without new production; a bounce cannot remove a ready package from the portal.
- [ ] Checklist reminders have a disclosed cap and stop on completion or the applicable preference/event; exhaustion creates no refund, entitlement expiry, or production timer.
- [ ] Provider events and unknown send outcomes reconcile with bounded retries; changing contact ownership requires the authenticated recovery path.
- [ ] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A06, A19, A21, A31

**References:** [Operations](operations.md) · [Product](product.md) · [Privacy and security](privacy-and-security.md)

### T14: Implement the shared delivery verifier and refund reconciliation

**Tracking:** [#14](https://github.com/mayc2/santa-family-package/issues/14)

**Status:** Deadline/refund reconciliation implemented; full service-policy, actual provider money, and release evidence remain pending. **Priority:** P0. **Dependencies:** T07, T09, T11, T12.

**Execution boundary:** Test-mode financial fixtures; live refunds require approved merchant setup and funded liquidity.

Connect independent deadline scans and authenticated delivery-help requests to one deterministic verifier and permanent refund ledger. Reconcile payment/provider state, unresolved actions, and disputes without relying on telemetry.

**Done when:**

- [ ] The verifier distinguishes unfinished personalization, paid-access failure, initial delivery, correction/repair deadlines, statutory cancellation routing, and subjective complaints.
- [ ] Concurrent proactive/request checks produce one order-level obligation; immutable deadlines and actual complete readiness decide lateness, including completion during a scan.
- [ ] Timeout after refund acceptance, pending/failed statuses, dispute credit, and retries beyond provider idempotency retention cannot duplicate or over-credit the payment; pending is never displayed as refunded.
- [ ] Refund eligibility halts new billable work; already completed/in-flight full outputs may remain goodwill without canceling the obligation. Missing traces or an outage cannot erase owed money.
- [ ] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A06, A16, A17, A18, A22, A24

**References:** [Operations](operations.md) · [Data and api](data-and-api.md) · [Acceptance criteria](acceptance-criteria.md)

### T15: Implement retention, deletion, and authenticated rights handling

**Tracking:** [#15](https://github.com/mayc2/santa-family-package/issues/15)

**Status:** Core retention and customer content erasure implemented; full statutory/provider rights process and deployed retention evidence remain open. **Priority:** P0. **Dependencies:** T06, T08, T10, T12.

**Execution boundary:** Synthetic deletion/rights exercises now; actual legal periods and authority method depend on T02.

Implement versioned retention jobs, minimal financial/entitlement preservation, a deletion manifest outside the database recovery boundary, and an authenticated rights-request route with an operator exception path.

**Done when:**

- [ ] Inactive draft deletion removes child details while preserving paid entitlement; completed and never-ready content follow their distinct disclosed schedules without indefinite correction extensions.
- [ ] Deletion intent and its generation are durable before removal. Work claims and result commits check the generation; late in-flight outputs stay inaccessible and are swept before deletion completes. Retries cover database payloads, artifacts, orphaned outputs, workflow copies, and provider mechanisms.
- [ ] Minimal financial records, legal holds, backups, and deletion-manifest retention have separate documented purposes and durations; children's content is not retained solely for payment evidence.
- [ ] A synthetic access/deletion request verifies identity and relevant authority, exports only permitted information, revokes links, and leaves an auditable outcome without copying sensitive payloads into logs.
- [ ] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A07, A25, A26, A33, A34

**References:** [Privacy and security](privacy-and-security.md) · [Data and api](data-and-api.md) · [Operations](operations.md)

### T16: Add operating reports, alerts, and exception views

**Tracking:** [#16](https://github.com/mayc2/santa-family-package/issues/16)

**Status:** Durable reports, evidenced cost journal, and exception records are implemented; actual reconciled expense data, configured destinations, and deployed operation remain open. **Priority:** P1. **Dependencies:** T07, T09, T11, T13, T14.

**Execution boundary:** Synthetic telemetry and report reconciliation; production destinations require restricted configuration.

Build on the tested T03 OpenTelemetry, redaction, and workflow instrumentation to produce a durable daily report, operating views, material alerts, and a small operator exception queue. Extend existing telemetry alongside each feature; this task is not the start of observability. Separate operational measurement from advertising attribution.

**Done when:**

- [ ] Reports reconcile payments and actual refund states once, measured provider costs, fees, allocated infrastructure, acquisition spend, and all outstanding entitlements; unfinished purchases are not treated as cost-free profit.
- [ ] Delivery percentiles, aged work, stale leases, reconciliation health, notification failures, funding/headroom, and exception counts derive from durable records with identified denominators.
- [ ] Metrics have bounded labels; synthetic sentinels do not appear in logs/traces/reports. No pixels, session replay, email tracking, child profiles, or advertising matching is enabled.
- [ ] Daily summaries and immediate material alerts use configured operator destinations; narrow recovery actions require operator authority. Campaign attribution limitations and manual aggregate spend input are explicit.
- [ ] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A24, A27, A29, A31, A34

**References:** [Operations](operations.md) · [Economics](economics.md) · [Privacy and security](privacy-and-security.md)

### T17: Create isolated staging deployment and protected release workflows

**Tracking:** [#17](https://github.com/mayc2/santa-family-package/issues/17)

**Status:** Release-evidence validation, paused-cutover deployment and opt-in independent-monitor scaffolds are implemented; isolated staging, protections, configured monitoring and deployment execution remain pending. **Priority:** P0. **Dependencies:** T01, T03, T14, T15, T16.

**Execution boundary:** Workflow code can be prepared locally; staging execution needs approved accounts, secrets, and test budget.

Extend CI only once application commands exist. Add staging deployment, scoped configuration/secrets, forward-compatible migrations, release checks, independent availability monitoring, and controlled rollback procedures. The implemented deployment requires `LIVE_SALES_ENABLED=false`, a pre-migration production admission check, and post-deployment origin/checkout/viewer-binding verification. Live feature-flag activation and audited D1 admission resumption remain separate reviewed actions after acceptance.

**Done when:**

- [ ] Staging uses separate databases, buckets, test payment mode, secrets, and synthetic fixtures; untrusted pull requests cannot access deployment credentials.
- [ ] Adult/viewer bindings, sender DNS/authentication, provider permissions, resource jurisdictions, and effective approved data settings have verified deployment checks.
- [ ] Migrations and workflow upgrades preserve accepted entitlements and compatible in-flight execution; rollback does not reverse money movement or drop required records.
- [ ] An independent monitor notices missing application/reconciler heartbeat and external unavailability; production deployment and enabling Checkout remain separate controlled release actions.
- [ ] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A24, A29, A31, A33

**References:** [Operations](operations.md) · [Implementation plan](implementation-plan.md) · [Privacy and security](privacy-and-security.md)

### T18: Prove restore safety and rehearse incidents

**Tracking:** [#18](https://github.com/mayc2/santa-family-package/issues/18)

**Status:** Recovery core tested with injected external evidence; actual external completeness, restore, and incident rehearsal remain pending. **Priority:** P0. **Dependencies:** T14, T15, T16, T17.

**Execution boundary:** Staging exercises with synthetic records; actual backup/restore capability and operator route required.

Implement and rehearse recovery from a database snapshot older than a completed refund, access revocation, and child-data deletion. Exercise the privacy/security incident and off-season entitlement runbooks.

**Done when:**

- [ ] Restore freezes mutations, reconciles external payment/refund and object state, invalidates restored sessions/capabilities, removes restored OTPs, and reapplies later deletion intent before reopening.
- [ ] A real staging restore produces no duplicate credit, revived revoked authority, or re-exposed deleted child content; missing actions resume only from verified durable evidence.
- [ ] A synthetic incident reaches the responsible operator, records containment and impact assessment, and supports required notice decisions/timing under the actual launch rules.
- [ ] Backup aging, recovery horizon, deletion-manifest durability, off-season access/funding, and service-closure handling have concrete runbooks with measured recovery limits.
- [ ] The implementation includes focused tests for its material state, authorization, concurrency, and failure boundaries as applicable, plus redacted spans/metrics through T03; synthetic checks verify useful context without sensitive payloads.

**Acceptance coverage:** A24, A25, A26, A34

**References:** [Operations](operations.md) · [Privacy and security](privacy-and-security.md) · [Acceptance criteria](acceptance-criteria.md)

### T19: Complete release evidence and validate the delivery promise

**Tracking:** [#19](https://github.com/mayc2/santa-family-package/issues/19)

**Status:** Open; full release evidence is blocked on the actual configuration, decisions, and required exercises. **Priority:** P0. **Dependencies:** T02, T04, T12, T13, T14, T15, T16, T18.

**Execution boundary:** Blocked for release completion until all prerequisites and actual configuration evidence are available.

Certify the actual runtime/provider accounts and run the release-candidate evidence matrix across all 35 acceptance scenarios, including production-like concurrency, failure boundaries, browser inventory, accessibility, legal disclosures, and measured unit economics. Local fixture success from T04 or T11 cannot substitute for provider quality, actual settings, quotas, and performance evidence.

**Done when:**

- [ ] Each A01–A35 record identifies the application/configuration/policy revision, synthetic fixture, method, observed result, evidence, review date, and unresolved issue; no failed or blocked mandatory criterion is marked passed.
- [ ] Maximum-family simultaneous submissions fit tested quotas, memory, global concurrency, cost budget, and delivery promise; admission headroom includes all unfinished paid obligations and payable sessions.
- [ ] Observed browser/storage/provider/log inventories match approved processing; authority, consumer cancellation, generated-content disclosures, email tracking, and privacy/transfer settings are verified for actual markets.
- [ ] A release rehearsal includes purchase/recovery, helper submission, full assets, correction, failure refund, missing heartbeat, and restore. Any changed promise/provider/market returns to the relevant decision and tests before sale.

**Acceptance coverage:** A01, A02, A03, A04, A05, A06, A07, A08, A09, A10, A11, A12, A13, A14, A15, A16, A17, A18, A19, A20, A21, A22, A23, A24, A25, A26, A27, A28, A29, A30, A31, A32, A33, A34, A35

**References:** [Acceptance criteria](acceptance-criteria.md) · [Decisions](decisions.md) · [Implementation plan](implementation-plan.md) · [Economics](economics.md)

### T20: Open and evaluate a capped paid pilot

**Tracking:** [#20](https://github.com/mayc2/santa-family-package/issues/20)

**Status:** Not started; paid pilot remains blocked by T19 and its approved cohort/exposure budget. **Priority:** P1. **Dependencies:** T19.

**Execution boundary:** Live business action; blocked until release gates pass and production/ad-spend authorization is recorded.

Release the single family package with a measured promise, funded obligation ceiling, working reports/exception ownership, and a finite experimental-loss budget. Run one small acquisition experiment only after delivery is proven.

**Done when:**

- [ ] Production health, processing settings, payment/refund configuration, legal disclosures, domains, monitor delivery, and rollback readiness are checked before Checkout opens.
- [ ] Sales and optional acquisition stay within private caps; pausing new orders preserves access, fulfillment, deletion, and refunds for accepted purchases.
- [ ] A defined pilot review compares completion time, package quality, checklist completion, refunds/support, actual costs, outstanding commitments, and conversion denominators against the predeclared stop/continue criteria.
- [ ] Capacity or acquisition grows only from observed margin and operational headroom. Any ongoing disputes, rights requests, incidents, and later unfinished-order fulfillment have accountable ownership.

**Acceptance coverage:** A23, A24, A27, A33, A35

**References:** [Implementation plan](implementation-plan.md) · [Operations](operations.md) · [Economics](economics.md) · [Decisions](decisions.md)

## Completion and scope rules

- An unfinished checklist remains paid and resumable. No task adds inactivity refunds, silently expires that entitlement, or starts its production timer before valid submission.
- The durable ledger determines payment, readiness, and refund outcomes. OTel supports diagnosis; traces cannot decide whether money is owed.
- A ready package has every promised asset from one revision and working private access. A successful provider request or sent email is insufficient.
- Refund automation remains deterministic, idempotent at the application level, and reconciled against provider state. Disputes, privacy matters, incidents, and ambiguous complaints retain an operator path.
- Real children and customer records are excluded from development, previews, benchmarks, and public evidence. Sensitive provider records, active thresholds, credentials, and incident details remain outside the public repository.
- T03 establishes executable workflows, focused tests, and tested OpenTelemetry before customer features. T04–T18 include tests and safe telemetry alongside their own behavior. T19 is the integrated release gate, not a replacement for testing critical invariants in the task that implements them. Acceptance coverage names responsibility; it does not claim a passing result.

## Related documents

[Workflow contracts](workflows.md) · [Implementation plan](implementation-plan.md) · [Acceptance criteria](acceptance-criteria.md) · [Decision register](decisions.md) · [Product requirements](product.md) · [Architecture](architecture.md) · [Operations](operations.md)

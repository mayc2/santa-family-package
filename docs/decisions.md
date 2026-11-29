# Decision register

Status: design baseline, 28 November 2026. Decisions in this register describe the planned system. They do not indicate that code, infrastructure, legal review, or provider validation is complete.

## Status definitions

| Status | Meaning |
| --- | --- |
| Accepted requirement | A product or safety invariant retained throughout implementation |
| Selected design | The implementation direction, subject to its stated technical or operational validation |
| Proposed default | A planning value that requires approval and evidence before becoming a customer commitment |
| Open gate | A decision that blocks the affected feature or live launch until resolved |
| Deferred | Outside the first release; reconsider only for a measured product or technical need |

## Product and customer obligations

| ID | Decision | Status | Reason and consequence |
| --- | --- | --- | --- |
| D01 | One prepaid family package; personalization follows payment | Accepted requirement | Keeps the offer and funnel small. Static samples precede payment; billable personalized production requires a verified paid order. |
| D02 | An unfinished checklist remains a paid, resumable entitlement | Accepted requirement | Inactivity is not a production failure. It starts no delivery deadline and creates no automatic refund or expiry. Minimal entitlement records and future fulfillment funding remain necessary. |
| D03 | Adults purchase and provide personalization; no child account or email | Accepted requirement | Reduces onboarding and data collection. The absence of child accounts does not remove the need to assess child-privacy obligations. |
| D04 | Grandparents can buy without a recipient email and delegate setup | Accepted requirement | Purchase is independent of knowing a child's or parent's address. The authority gate precedes child details; helper access is scoped and excludes billing/refunds. |
| D05 | $9.99, up to four children, English/US/USD | Proposed default | Provides a concrete initial cost and scope model. Selling entity, actual market, price, tax, and rights remain launch decisions. |
| D06 | Letter, certificate, shorter audio companion, and private presentation | Proposed default | A finite deliverable supports predictable production. The audio is a separate script, not a promised full reading of the letter. Exact inclusions and quality must be validated before sale. |
| D07 | One customer correction within seven days; completed-file access for 90 days | Proposed default | Bounds the included service. Platform defects are separate from customer corrections; access and retention dates must be disclosed and consistent. |
| D08 | Production guarantee begins after valid checklist submission | Accepted requirement | The customer's unfinished setup does not consume the production window. A separate paid-access obligation still requires usable setup and recovery. |
| D09 | 30-minute outer deadline, with a normal target below five minutes | Proposed default | The promise must be supported by maximum-size and peak-load measurements. Accepted corrections and verified defect repair need their own recorded deadline. |
| D10 | Verified service failures use a deterministic refund decision | Accepted requirement | Proactive and requested checks share one verifier. Legal cancellation rights remain distinct from inactivity and technical failure. |

## Architecture and financial correctness

| ID | Decision | Status | Reason and consequence |
| --- | --- | --- | --- |
| D11 | TypeScript/React on Workers, D1, private R2, and Workflows | Selected design | Keeps the runtime small with managed execution and storage. Auth, rendering, AWS signing, database concurrency, and actual quotas require technical proof. |
| D12 | Two deployment entry points for adult operations and child presentation | Selected design | The viewer has narrow routes and no payment, email, or generation credentials. Authorization and binding permissions enforce isolation; the hostname alone cannot. |
| D13 | Hosted Stripe Checkout with a durable event inbox and reconciliation | Selected design | Keeps card entry outside the application while preserving server-owned price and payment verification. The integration still has applicable PCI and payment obligations. |
| D14 | Browser-bound checkout return grants access only to the new order | Accepted requirement | A payment email string is not a verified account identity. Prior orders require established adult authentication. |
| D15 | Email OTP for returning adults, with explicit hashing, atomic consumption, and shared limits | Selected design | A narrow identity store is implemented and locally tested; [its design record](../src/identity/README.md) explains the choice. Better Auth remains a deferred alternative, not a proven incompatible adapter. Actual mailbox-delivery and operator issuer/MFA evidence remain deployment gates; OTP does not prove parental responsibility. |
| D16 | Independent payment, personalization, fulfillment, and refund states | Selected design | Prevents contradictory status handling. A paid unfinished order and a late-ready refund-eligible order are both valid combinations. |
| D17 | Atomic submitted revision plus transactional outbox | Accepted requirement | A closed browser or missed dispatch cannot lose accepted work. Guarded SQL and uniqueness constraints must enforce the invariant under concurrency. |
| D18 | Deterministic workflow identities and bounded provider attempts | Accepted requirement | Known completed effects can be reused. Unknown outcomes remain recorded; external generation is not assumed to execute exactly once. |
| D19 | Entire manifest verified before readiness | Accepted requirement | Every promised child asset must be usable and from the same revision. A successful model response or email notification is insufficient. |
| D20 | Durable order/refund ledger is the source of financial truth | Accepted requirement | Sampled or missing OTel traces cannot decide payment, delivery, or refunds. Permanent obligations and reconciliation outlive provider idempotency-key retention. |
| D21 | Admission covers paid unfinished orders and still-payable checkout reservations | Accepted requirement | New sales cannot exceed funded and tested obligations. A local timeout does not release a session that the payment provider can still accept. |
| D22 | Pause new sales before interrupting existing recovery and refunds | Accepted requirement | Cost and capacity controls preserve obligations already accepted. Current risk settings remain private operational configuration. |
| D23 | Native observability and one redacted daily report | Selected design | Starts with a small operating surface. Exportable telemetry is optional, bounded, and separate from durable financial records. |

## Privacy, content, and retention

| ID | Decision | Status | Reason and consequence |
| --- | --- | --- | --- |
| D24 | Essential-only storage and operational measurement in the first release | Selected design | Excludes marketing pixels, session replay, retargeting, and email open/click tracking. Actual storage/network behavior must qualify under the applicable rules; the design alone does not decide consent-banner requirements. |
| D25 | Minimize child information and isolate its retention from financial records | Accepted requirement | Draft expiry must preserve paid entitlement. Completed files, never-ready failures, diagnostics, and financial evidence have separate documented schedules. |
| D26 | Draft inactivity deletion at 90 days and completed-file deletion after 90-day access | Proposed default | Limits content retention. Advance notices, actual access dates, backup limits, and rights handling require consistent implementation. |
| D27 | Independent deletion manifest survives database restoration | Selected design | A restore must not revive deleted child content, revoked access, stale OTPs, or an already completed refund. Recovery replays deletion intent and reconciles external state before reopening. |
| D28 | Nova text candidate and Polly stock voice | Selected design | Selected for evaluation within the proposed cost model. Quality, account/region retention controls, logging behavior, effective improvement opt-out, and terms must pass before personal data is sent. |
| D29 | Generated content is untrusted, tool-free, bounded, and validated | Accepted requirement | Model output cannot change recipients, permissions, payments, or refunds. Rendering and speech markup are constructed from validated fields. |
| D30 | Fallback must meet the same advertised package promise | Accepted requirement | An outage cannot silently downgrade a personalized package or omit audio. An unsuitable fallback triggers the defined failure path. |
| D31 | Separate Santa domain with honest required disclosures | Selected design | Reduces accidental exposure to commerce. It does not promise that payment or generation will remain undiscoverable. |

## Open launch gates

| Gate | Required outcome | Blocks |
| --- | --- | --- |
| G01 — Entity and markets | Documented establishment, sales territories, tax treatment, and consumer requirements | Real payments and final terms |
| G02 — Child information | Applicable child-service assessment, lawful bases, authority/consent method, notices, and any required DPIA | Collection of real child details |
| G03 — Provider processing | Approved recipient entities, agreements, transfers, regions, effective retention/logging settings, and subprocessor register | Sending personal information to a provider |
| G04 — Product quality | Accepted synthetic letters, narration, fonts, duration, maximum family layout, and complete accessible outputs | Final offer and production provider selection |
| G05 — Auth and atomicity | Proven adapter behavior, session boundaries, shared OTP limits, and database invariants | Paid launch |
| G06 — Deadline and capacity | Measured worst-case/peak performance, provider quotas, recovery behavior, and configured exposure | Advertising a delivery promise and increasing admissions |
| G07 — Money and operations | Refund liquidity, learning-loss budget, pending-obligation funding, safe pause controls, and exception ownership | Paid acquisition and live selling |
| G08 — Release evidence | Passing acceptance criteria, cookie/network inventory, restore exercise, rights/incident exercise, and accurate disclosures | Controlled release |

Evidence requirements are defined in the [implementation plan](implementation-plan.md), [acceptance criteria](acceptance-criteria.md), and [privacy and security review](privacy-and-security.md). A blocked gate fails closed for the affected operation; it is not bypassed by switching silently to another region, provider, or privacy assumption.

## Deferred scope and reconsideration triggers

| Item | Current position | Reconsider when |
| --- | --- | --- |
| Additional package tiers and languages | Deferred | The first offer has measured demand, predictable fulfillment, and manageable support |
| Child mailboxes or accounts | Deferred | A separate product need justifies identity, consent, moderation, and support cost |
| Physical mail, video, live chat, uploads, or voice cloning | Deferred | A distinct scope, privacy, safety, economics, and operational assessment is complete |
| Always-on servers, containers, Redis, and a second queue | Deferred | A measured requirement cannot be met by the selected managed path |
| Postgres or another database | Deferred | Verified write contention, storage, or SQL requirements justify migration |
| Dedicated rendering runtime | Deferred | Required fonts/layout/native libraries exceed the tested Worker path |
| Self-hosted monitoring | Deferred | A demonstrated operational requirement justifies its recurring maintenance |
| Marketing pixels, identity matching, or retargeting | Deferred | Adult consent/lawful-basis design, provider review, and measurement value justify the additional data flow |

Changes to an accepted requirement require an explicit product or architecture decision, corresponding contract/tests, and review of already sold entitlements. A new policy version does not silently alter a purchaser's existing package or deadline history.

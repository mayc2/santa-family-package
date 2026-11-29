# Acceptance criteria

Status: **release acceptance not executed**. Local implementation and synthetic checks are recorded in the [implementation evidence map](implementation-status.md). These criteria remain required for the actual release candidate; local coverage does not mark a criterion passed or establish a deployed service audit or certification.

The baseline preserves 35 acceptance scenarios. Every mandatory scenario requires evidence against the release candidate before live sales. Provider tests use approved accounts and synthetic data; development fixtures contain no real children or customer records.

Related documents: [implementation plan](implementation-plan.md), [product](product.md), [data and API](data-and-api.md), [operations](operations.md), and [privacy and security](privacy-and-security.md).

## Required scenarios

| ID | Scenario | Required result |
| --- | --- | --- |
| A01 | Unpaid or failed checkout | No entitlement is fulfilled and no text/speech provider call occurs. |
| A02 | Duplicate/out-of-order payment events | One logical paid order; verified amount/currency/product; repeated webhooks do not duplicate fulfillment or financial actions. |
| A03 | Checkout with someone else's email | The current-browser grant sees only the new order. It cannot expose earlier orders or change the email owner's identity. |
| A04 | Close browser after payment | The order persists and can be recovered by the correct purchaser. The success redirect is not the sole fulfillment trigger. |
| A05 | Grandparent lacks recipient email | Purchase and adult setup sharing work without child or parent email entry at checkout. |
| A06 | Leave checklist unfinished | The paid entitlement remains resumable. Reminders stop at their cap. No automatic inactivity refund, production deadline, or silent order expiry appears. |
| A07 | Draft retention expires | Child draft data is removed under policy, while the paid entitlement remains available for new details. |
| A08 | Invitation preview and race | GET previews do not consume access; two accept/submit attempts cannot create two packages or leak payment data. |
| A09 | Concurrent edits and submit | A version conflict is visible; one immutable submitted revision and deadline are committed once. |
| A10 | Prompt/markup injection | Untrusted input cannot invoke tools, change recipients, alter refund state, expose other orders, or inject executable HTML/SSML. |
| A11 | Crash after DB commit before dispatch | Outbox reconciliation starts or finds the same logical workflow; the order does not remain stuck. |
| A12 | Timeout after provider accepts work | The unknown outcome is recorded; reconciliation runs where supported; any repeat remains bounded and costed. |
| A13 | Primary model unavailable | A quality-compliant fallback supplies all promised personalization or the order follows the failure policy; no silent generic downgrade. |
| A14 | Missing child/audio/PDF | The package is not marked ready. The full asset manifest, access, and content checks must pass. |
| A15 | Wrong glyph or long name | Validation/fallback prevents missing characters and clipped layouts; unexpected post-submission defects follow the guarantee. |
| A16 | Late completion versus refund scan | The original deadline and observed ready time remain immutable. Late success cannot erase a refund obligation. |
| A17 | Request and proactive refund race | Both call the same verifier; exactly one order-level refund obligation and one completed refund result. |
| A18 | Refund pending/failed/disputed | The real state is shown, reconciliation is safe, and the appropriate exception is raised; an accepted request is never labeled successful money return. |
| A19 | Email bounce or repeated resend | The package remains in the portal; resend never generates again. Recovery has an authenticated path and bounded attempts. |
| A20 | Cross-order and cached asset access | Changing the path, order, object, method, or byte range cannot expose another family. Revoked viewer access is denied. |
| A21 | Shared link through messaging apps | Previews are generic; bearer secrets and child data are absent from third-party requests, telemetry, and referrer headers. |
| A22 | Correction or defect repair | The original package remains usable; a complete matching revision publishes once. Its missed deadline creates one full-refund obligation without erasing the initial deadline. |
| A23 | Peak simultaneous submissions | The tested pilot peak fits quota, memory, cost, and promised time. New sales pause when obligations exceed tested headroom. |
| A24 | Global platform or provider outage | An independent monitor notices a missing heartbeat; recovered jobs/refunds reconcile; failures cannot disappear because their traces are missing. |
| A25 | Restore to before refund/revocation/deletion | No duplicate money, revived authority, or deleted child data. External state is reconciled, auth/OTPs are invalidated, and later deletions are reapplied before reopening. |
| A26 | Retain/delete an entire order | Live child data, artifacts, and links expire as disclosed; financial records and backups follow separate documented schedules. |
| A27 | Economics and attribution | Purchases/refunds are reported once, alongside actual costs and outstanding entitlements. All orders may complete. Optional tracking is absent; campaign/visit metrics show their limits. |
| A28 | Mobile/accessibility review | Checkout return, checklist save, OTP, downloads, keyboard/screen-reader use, and tap-to-play audio work on supported devices. |
| A29 | Privileged endpoint access | Purchaser and helper credentials cannot inspect other orders, pause sales, or invoke operator recovery. Every privileged action requires a verified operator role. |
| A30 | Open checkout admission race | All still-payable sessions count toward capacity. Concurrent payments convert reservations once; a local timeout alone cannot release a live reservation. |
| A31 | Cookie and network inventory | First visit, authentication, payment, and viewer flows match the documented storage/network inventory; unapproved trackers, pixels, and email tracking are absent. |
| A32 | Shared OTP limits and recovery | Concurrent attempts and resends cannot bypass single use or identity/IP/global throttles; an order ID alone cannot change buyer email or ownership. |
| A33 | Privacy and provider evidence | Actual markets, lawful bases, child-authority method, DPIA requirements/outcome, agreements, transfer route, and retention settings are recorded; unsupported configurations fail closed. |
| A34 | Rights and incident exercise | A synthetic access/deletion request preserves only justified records; a simulated breach reaches the operator and supports timely assessment and required notices. |
| A35 | Consumer and AI disclosures | Applicable early-supply/cancellation and AI transparency requirements are fulfilled and recorded; no blanket non-refundable or EU-only claim is published. |

## Interpretation of financial and timing criteria

- A production deadline is recorded only after valid submission. There is no deadline attached to an unfinished checklist. Loss of usable access to a paid entitlement is assessed separately as a service problem.
- Payment amount and currency come from verified provider/server records. Calculations use integer minor units; cumulative refunds and other credited amounts cannot exceed the refundable payment balance.
- A17 requires one logical financial resolution under concurrent callers. It does not assume an external network call can be made exactly once. Permanent records, provider idempotency, and reconciliation must preserve the outcome after timeout, retry, and idempotency-key expiry.
- A refund already owed remains owed after late readiness. An accepted request or a pending provider status cannot be presented as a completed refund.
- A22 preserves the original package and deadline history. An accepted correction has a separate revision/deadline; a verified platform defect does not consume the customer's correction allowance.
- Once refund eligibility stops billable work, successful already-running work may still complete. Goodwill access to complete outputs does not cancel the financial obligation or authorize additional production spending.

## Minimum verification depth

### Payment, identity, and entitlement

A01–A09, A29, A30, and A32 require server-side tests in addition to browser behavior. At least two unrelated purchaser identities and a scoped helper are used. A successful UI restriction is insufficient if the same forbidden action succeeds through a direct API request.

Payment fixtures cover forged signatures, valid replay, reordering, unexpected amount/currency, missing redirect, and a crash after the provider has accepted an action. The checkout-return test uses an email associated with another established purchaser and confirms that the new-order grant cannot retrieve earlier orders.

Concurrency tests run competing claims/edits/submissions and overlapping worker attempts. They verify durable records and provider calls, not only HTTP response counts. Admission tests include an old but still-payable checkout when new sales are paused.

### Content, production, and access

A10–A15 and A19–A23 cover maximum allowed family/input sizes, unsupported glyphs, escaped markup, malformed provider output, missing artifacts, mismatched revisions, and bounded retries. Each file in a ready manifest must be retrievable through an authorized path and denied to an unrelated family.

Access tests include normal GET, `HEAD`, range requests used for audio, downloads, expired sessions, revoked parent capabilities, derived viewer sessions, and shared-cache behavior. Messaging previews must not consume invitations or disclose a name, letter, or bearer token. Notification retries must reuse already stored assets.

### Refunds and resilience

A11–A12 and A16–A18, A22, A24–A25 require failure injection around each durable/external boundary: before persistence, after persistence, before the provider call, after provider acceptance, and before the result is recorded. At least one scenario advances time beyond the provider's idempotency-key retention window while preserving the permanent application obligation.

The restore exercise starts from a snapshot older than a completed refund, a capability revocation, and a child-data deletion. Mutations remain frozen until provider state, object versions, auth invalidation, and the independent deletion manifest have been reconciled. The expected outcome is an accessible legitimate entitlement with no revived deleted content or duplicate credit.

### Privacy, operation, and public claims

A07, A21, A25–A28, and A31–A35 require observed behavior and documented decisions. Actual browser requests/storage, vendor payloads, effective account settings, logs, and workflow state are inspected using synthetic sentinels.

Rights and incident exercises cover identity/authority verification, justified retention, escalation ownership, timing, and recordkeeping under the actual launch jurisdiction. Applicable legal requirements are resolved before launch; a generic checkbox or a processor's region setting does not satisfy this evidence on its own.

The economic report must distinguish collected cash, actual completed refunds, outstanding entitlements, production cost, allocated overhead, and acquisition spending. Unfinished orders must never be reported as cost-free profit. Marketing conversion measures require an identified denominator and attribution limitations.

## Evidence record

Each criterion's eventual record includes:

| Field | Requirement |
| --- | --- |
| Criterion and revision | Stable A01–A35 identifier, requirement revision, application commit, and relevant policy/template version |
| Environment | Staging/production-safe rehearsal, test mode, synthetic fixture set, and relevant configuration version |
| Method | Automated test, browser inspection, failure injection, provider configuration verification, or documented legal/operational review |
| Result | Not run, passed, failed, or blocked, with concrete observed facts |
| Evidence | Redacted test output, synthetic screenshots, invariant/query results, measured duration/cost, or referenced review record |
| Review | Execution date, reviewer, unresolved issue, and retest condition |

Sensitive operational references and account configuration evidence remain in private records. The public repository can contain synthetic tests and summarized evidence without customer content, live capabilities, credential values, or internal fraud settings.

## Release gate

All mandatory criteria must pass for the actual offer and deployment. Failed or blocked criteria cannot be silently waived by weakening customer promises, changing markets, or using an unreviewed provider. A material scope change requires a recorded decision and updated contracts, terms, implementation, and verification.

The first release remains a controlled pilot until measured delivery headroom, quality, support demand, refund behavior, and costs justify wider admissions. Post-release changes to identity, payment, provider processing, retention, or refund behavior trigger the relevant criteria again.

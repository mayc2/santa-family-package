# Data model and API contracts

Status: proposed contracts, 28 November 2026. Names and routes describe implementation intent; no production API is available.

The data model separates purchased entitlement, personalization, production, access, and money movement. A paid order can legitimately have no submitted checklist. A complete package can also owe a refund because it became ready after its deadline.

## Durable records

| Record | Required fields and invariant |
| --- | --- |
| Order | Opaque ID; unique Checkout/payment reference; purchaser reference; amount/currency; purchased entitlement; immutable offer and policy version; independent state axes |
| Checkout reservation | Stable attempt key; capacity reservation; provider session reference; provider-confirmed payable/expired/failed state; one conversion to a paid obligation |
| Personalization revision | Unique order/version; optimistic draft version; validated immutable submitted payload; `submitted_at`; `deadline_at`; prompt, template, model, and voice versions; revision purpose |
| Artifact manifest | Order/revision; complete expected asset set; private object keys; MIME type, size, checksum; accessibility verification time; atomic active-revision pointer |
| Capability | Hashed secret; order, purpose, and permitted scope; expiry; revocation epoch; claim state where applicable |
| Session | Adult/helper/viewer role; identity or capability reference; idle/absolute expiry; revocation epoch; no role derived from a supplied email string |
| Provider attempt | Logical action and attempt number; provider request reference when available; status including unknown outcome; bounded input size; estimated and measured usage/cost |
| Event inbox | Unique provider event ID; verified source; processing state; outcome; no repeated effect from duplicate delivery |
| Outbox | Unique logical action; retry count; next attempt; claim/lease state; action payload limited to necessary references |
| Refund obligation | Unique order-level obligation; policy reason and evidence; amount/currency; original payment; durable idempotency key; provider refund reference; actual lifecycle state |
| Audit/event ledger | State transition, actor, reason, timestamp, and required financial evidence; no copied child text |
| Report aggregate | Operational and monetary totals, optional adult source/promo reference, measured costs, and outstanding obligations |
| Deletion manifest | Opaque target IDs, scope, and deletion time stored outside the database recovery snapshot |

Primary keys, unique constraints, conditional updates, and guarded inserts enforce accepted state changes. Application checks alone do not protect concurrent requests.

## Independent state axes

```text
payment:          pending | paid | failed | disputed
personalization:  not_started | draft | submitted
fulfillment:      not_started | queued | running | ready | failed | cancelled
refund:           none | eligible | requested | pending | succeeded | failed
```

These axes describe current state while immutable events retain its history. Refund processing does not erase the original payment fact. Corrections have a separate revision lifecycle and cannot reset the original production deadline or overwrite prior evidence.

| Example | Interpretation |
| --- | --- |
| Paid + personalization not started | Normal outstanding entitlement; no automatic refund or production deadline |
| Paid + submitted + queued | Accepted work with an immutable deadline and durable dispatch intent |
| Ready + refund eligible | Complete package delivered late; refund obligation remains |
| Failed + refund pending | Production stopped; refund execution has not completed |
| Disputed | Payment dispute requires reconciliation before any competing credit action |

## Transaction boundaries

### Payment confirmation

Webhook processing verifies the signature over the required raw body, validates the payment's amount, currency, and relationship to the order, and records the event once. Payment confirmation converts a matching reservation to a paid entitlement once. Out-of-order events and delayed success-page loads cannot create duplicate orders or remove an established paid obligation.

Payment status is read from verified server state. The browser return URL is not a financial event. A checkout-return grant can access only its new order and cannot reveal prior purchases under an unverified email address.

### Draft submission

Submission requires an authorized purchaser or claimed helper, current draft version, validated input, valid authority status, available entitlement, and accepted budget reservation. One atomic database operation freezes the revision, records `submitted_at` and `deadline_at`, and establishes its outbox action.

The outbox action must be conditional on the accepted transition. An update affecting zero rows must not be followed by an unconditional job insert. Repeated requests with the same logical submission return the accepted revision; conflicting payloads or versions return an explicit conflict.

### Publication

The expected asset set is derived from the immutable revision. Each child requires every promised format. Nonempty data, expected MIME types, checksums, supported content, and working authorized access are verified before publication.

One guarded transition publishes the complete manifest and records its actual readiness time. Missing, stale, or mismatched assets cannot produce a ready state. Replacement revisions switch the active pointer only after complete validation; an existing complete package remains available during correction.

### Refund creation

Proactive checks and authenticated customer requests use the same deterministic verifier. It evaluates original payment, policy snapshot, deadlines, complete-manifest evidence, earlier refunds, and disputes. The verifier creates the unique order-level obligation before any external refund request.

The financial record remains the duplicate-prevention authority even if a provider's idempotency-key window has elapsed. Unknown provider outcomes require reconciliation before a repeated money-moving request. A late successful Workflow cannot remove an existing obligation or backdate readiness.

External payment, generation, email, and Workflow calls cannot share the database transaction. Durable intent, stable identities, bounded retries, and reconciliation bridge those boundaries. References: [D1 database API](https://developers.cloudflare.com/d1/worker-api/d1-database/), [Stripe webhooks](https://docs.stripe.com/webhooks), and [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests).

## Authorization scopes

| Principal | Permitted actions | Excluded actions |
| --- | --- | --- |
| Purchaser | Manage owned orders, complete/delegate setup, review packages, request eligible financial help, revoke sharing | Access unrelated orders or use an unverified new checkout to claim an existing identity |
| Adult helper | Claim a scoped invitation, edit/submit the assigned draft, review its package | View billing, change purchaser, authorize refunds, or administer other orders |
| Child viewer | Read/play the allowed family or child presentation | Edit input, submit text, start production, perform adult login, or discover unrelated orders |
| Operator | Inspect redacted exceptions and perform explicitly authorized audited recovery | Inherit privilege from a buyer/helper session or routinely browse family content |

Order IDs are references rather than credentials. Endpoint authorization validates the actual principal, purpose, order, revision, expiry, and revocation state. Operator authentication is separate and requires a strong, allowlisted identity with MFA.

Returning adults use email OTP after an adapter and atomicity spike. The design requires hashed codes, short expiry, single use, bounded attempts, resend throttles, and durable shared abuse limits. Authentication is available only for an existing paid-order identity or a valid invitation. Exact operational risk thresholds remain private configuration. [Better Auth email OTP](https://better-auth.com/docs/plugins/email-otp) is the proposed integration reference.

Capabilities have at least 128 bits of random entropy and are stored only as hashes. Their roles, expiry, and revocation are explicit. Link previews and GET requests do not consume or submit an adult invitation.

## Proposed endpoint boundaries

| Boundary | Authorization and behavior |
| --- | --- |
| `POST /checkout` | Server-selected offer and price; attempt idempotency; admission reservation; limited checkout-return nonce |
| `GET /orders/{id}` | Purchaser or assigned helper; response excludes fields outside that role |
| `PATCH /orders/{id}/draft` | Authorized editor; optimistic version guard; safe validated fields; recoverable conflict response |
| `POST /orders/{id}/submit` | Authorized editor; idempotency and version guards; atomic entitlement/revision/outbox acceptance |
| `POST /orders/{id}/corrections` | Authorized customer correction entitlement; immutable replacement revision; separate recorded deadline |
| `POST /orders/{id}/invitations` | Purchaser; narrow setup scope; no billing authority |
| `POST /orders/{id}/sharing/revoke` | Purchaser; scoped revocation with an auditable generation/epoch change |
| `POST /presentation/redeem` | Purpose-bound token exchange into a read-only presentation session |
| `GET /presentation/assets/{id}` | Viewer scope checked on every object, byte-range, HEAD, and download operation |
| `POST /orders/{id}/help` | Scoped access; financial actions require purchaser authentication; deterministic evidence and duplicate throttling |
| `GET /orders/{id}/refund` | Purchaser; actual refund state and safe provider-independent explanation |
| `POST /webhooks/{provider}` | Verified provider signature, event deduplication, durable handling, and reconciliation |

State-changing adult requests use session-bound CSRF protection and Origin validation. Cookies, cross-origin permissions, viewer isolation, and response headers are specified in [privacy and security](privacy-and-security.md).

## Data lifecycle

| Data class | Proposed lifecycle |
| --- | --- |
| Paid unfinished entitlement | Minimal purchaser contact, payment reference, and entitlement remain until fulfillment, resolution, or a justified legal/account action; no inactivity expiry |
| Unsubmitted child details | Delete after 90 days of draft inactivity with advance adult notice; retain the entitlement and support fresh personalization |
| Submitted details and completed assets | Delete from live storage 90 days after initial readiness; show expiry before purchase and in the portal |
| Never-ready failed order content | Delete inputs and partial artifacts within seven days of the terminal fulfillment decision, even while a financial refund is pending |
| OTP and sessions | Short, explicit lifetimes; single-use/revocation semantics; no indefinite access |
| Diagnostics | Short redacted retention; no names, letter text, audio, contact details, OTPs, or bearer material |
| Financial/audit records | Minimum justified by tax, payment, dispute, and legal obligations, separately from child content |
| Backups | Disclosed aging window and restore-time deletion reapplication |

Correction does not silently extend retention indefinitely. Deletion covers database payloads, objects, abandoned outputs, Workflow copies, and relevant provider copies under documented mechanisms. Minimal financial evidence may remain when child content is removed.

The deletion manifest survives restoration of an older database. Durable deletion intent is recorded before removal; reconciliation completes interrupted deletion. Restore must invalidate revived sessions/capabilities and OTP records, reconcile money externally, and reapply subsequent deletions before serving data. See [operations](operations.md).

## Reporting data boundaries

Operational counts derive from durable events rather than browser analytics. Optional adult-entered source or promo information is separated from child content. No automatic visitor identifiers, marketing pixels, or child behavioral profiles are part of the baseline.

Metrics use bounded stage/status/provider labels. Order IDs may appear in appropriately protected diagnostic spans but not as metric dimensions. Customer-facing reports and operator emails contain no raw child input or private viewer tokens.

## Related documents

- [Product requirements](product.md)
- [Architecture](architecture.md)
- [Operations](operations.md)
- [Privacy and security](privacy-and-security.md)
- [Acceptance criteria](acceptance-criteria.md)

# Adult identity and scoped capabilities

This module implements the local identity boundary. It contains no email-provider request, HTTP route, cookie writer, payment executor, operator JWT verifier, or child account. Its integration points are explicit server callbacks and D1 transactions.

## Public contracts

`IdentityService` receives a D1 binding, a 32-byte secret pepper encoded as 64 hexadecimal characters, separate adult/viewer origins, a clock, private operating limits, a mail transport, and authoritative eligibility/ownership lookups. Production mode requires an explicit complete policy and an approved transport. `SYNTHETIC_IDENTITY_POLICY` is a local fixture, not a recommended live abuse threshold.

| Method | Boundary |
| --- | --- |
| `resolveBuyerRef(email)` | Trusted checkout preparation maps a normalized adult address to an opaque durable buyer reference. This creates no authenticated access. |
| `requestOtp` | Requires the adult origin and POST, applies shared identity/client/global budgets, and returns the same accepted shape for eligible, unknown, and suppressed requests. Only the injected transport receives the code. |
| `verifyOtp` | Counts attempts atomically, verifies the keyed hash, and consumes the challenge plus creates its purchaser session in one guarded D1 batch. |
| `mintCheckoutSession` | Internal payment-return integration only. Requires the paid order and matching persisted nonce-claim evidence. A stable claim token permits retry after a claim/session crash gap. |
| `authenticateSession` | Enforces audience, absolute/idle expiry, account epoch, capability scope, and revocation against primary D1 state. |
| `authorizeMutation` | Additionally requires an exact adult Origin, an unsafe method, and the session-bound CSRF token. |
| `createCapability` | Purchaser or same-order checkout session may delegate setup or create presentation access. A helper cannot redelegate. |
| `inspectCapability` | Read-only generic preview; never claims the invitation, creates a session, or discloses family/order details. |
| `claimHelper` / `redeemViewer` | Require POST and the correct origin; helper claims succeed once, while viewer redemptions are separately bounded. |
| `revokeCapability` | Revokes the link and all derived sessions through the durable capability epoch. |
| `signOut` / `revokeAllBuyerSessions` | Require session-bound mutation authorization. Account-wide revocation is restricted to a mailbox-authenticated purchaser. |
| `pruneExpiredCredentials` | Internal maintenance removes unusable credential records and expired throttle buckets without deleting account mappings or paid entitlements. |

`canAccessOrder` accepts only a principal produced by authenticated server code and an authoritative order record. Purchasers use the immutable `buyerRef`; checkout, helper, and viewer principals carry only their permitted order scope. Helpers may edit and review their assigned package, but cannot delegate or request refunds. Viewers may only view. An order ID, supplied email, or request-body role is never authentication.

The HTTP adapter must set host-only `Secure`, `HttpOnly`, explicitly `SameSite` session cookies; keep credentials out of URLs; require the correct method; bound request bodies; and preserve private/no-store responses. The identity module independently checks Origin and CSRF for state changes. The client key used by throttles must come from trusted ingress information, not an arbitrary body value or untrusted forwarded header. The isolated viewer should call a narrow server gateway rather than receive the adult database binding.

## Atomicity, cryptography, and telemetry

OTP codes have eight uniformly generated decimal digits. Secret material uses Web Crypto randomness. Domain-separated HMAC-SHA-256 protects OTPs, sessions, CSRF tokens, capability secrets, email lookup keys, and throttle keys; raw OTPs, tokens, email addresses, and client addresses are not stored in these tables. Web Crypto HMAC verification handles secret comparison rather than JavaScript string equality.

The email policy is an explicit ASCII, case-insensitive mailbox lookup. It does not remove dots or plus tags. Internationalized mailbox support is not claimed. Mailbox verification is separate from any legally required parental-authority verification.

Authentication reads use a first-primary D1 session. Conditional updates, uniqueness constraints, and transactional batches guard attempts, OTP consumption, session creation, and capability claims. A callback check does not substitute for these guards. A denied throttle bucket can still consume another bucket's allowance; conservative consumption cannot increase the permitted total. Expiry uses strict `expires_at > now`: a credential is invalid at its expiry instant.

Application telemetry contains only a closed stage and outcome. Its callback cannot change identity outcomes. Native platform fields, mail-provider metadata, and real export settings require their own staging inspection. The module does not assume that a sampled trace establishes an authentication or payment fact.

Implementation references: [D1 batch transactions](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch), [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/), and [Workers test bindings](https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/).

## Adapter decision and remaining gates

Better Auth was a provisional integration in the design. It has not been shown incompatible, and no such claim is made. This implementation instead keeps the narrow OTP/capability path dependency-light so its D1 predicates and scope rules can be tested directly. The added responsibility for reviewing custom authentication is explicit; a library swap would still have to preserve these invariants.

The local tests exercise actual emulated D1/Web Crypto behavior, including competing OTP consumers, resend/attempt budgets, checkout scope, invitation races, audience isolation, and revocation. They do not certify the deployed account, mail service, edge configuration, threat model, or legal authority gate.

Before live use, verify private limits against expected traffic and shared-family networks; actual sender delivery and recovery; a durable mail handoff that does not expose account eligibility through delivery status or timing; ingress client-key trust; cookie and browser behavior; native traces/exports; deployment-region behavior; and incident/restore procedures. A lost helper-claim response may require the purchaser to revoke and issue a fresh invitation; this module does not weaken single-use semantics by replaying a claimed bearer link.

The pepper also protects the durable email lookup. Rotating it without a deliberate key-version/migration procedure would make existing mappings inaccessible. A tested rotation/recovery plan remains a launch gate; production secrets must not be casually replaced. Restoring a database must explicitly invalidate restored sessions/capabilities and remove restored OTPs before reopening access.

Operator identity is a separate injected verifier contract. It defaults to denial, checks approved verifier mode in production, and requires the configured issuer, audience, subject allowlist, unexpired assertion, and verified MFA evidence. The configured JWT adapter below implements signature and claim verification; no actual MFA provider/account has been configured or certified. Operator mutation routes still require their own CSRF/Origin protection, action authorization, and audit record.

## Adult contact storage

`AdultContactStore` encrypts only adult transactional addresses with AES-GCM-256. A random nonce and additional authenticated data pin every ciphertext to its buyer reference, schema version, and key version. The contact key is separate from the identity HMAC pepper. Configured deployments require `CONTACT_ENCRYPTION_KEY` and `CONTACT_ENCRYPTION_KEY_VERSION`; optional `CONTACT_PREVIOUS_KEYS` permits a bounded read-key rotation window. The public synthetic key is accepted only in local fixture mode.

Mailbox verification is recorded only after successful OTP verification. Reminder preference is separate from required transactional delivery and is preserved across contact refresh and key rotation. Removal clears ciphertext and installs a durable tombstone; an ordinary racing checkout write cannot silently restore it. Production removal/restore policy, retention of financial evidence, key rotation, and restore rehearsal still require the recorded operational decisions. Plaintext is supplied only to the server-owned recipient resolver or OTP transport.

## Authority evidence and customer requests

`AuthorityEvidenceStore` records a separately approved adult authority method before child information is read or saved. Configured environments require an `AUTHORITY_POLICY` containing a version, `approved-adult-assertion` method, private approval reference, exact notice text, and evidence lifetime. Missing or changed policy requires the adult to complete the current step. The notice is displayed as text; the browser submits only its policy version and explicit confirmation. The database binds evidence to the order, authenticated actor session, notice hash, approval version, and deletion generation. Draft-write triggers reject an expired, revoked, or stale-generation evidence reference even if removal races the HTTP request.

This is an evidence-capture implementation. It does not establish that an adult assertion satisfies the applicable child-service rules; the actual method and notice require the recorded legal/privacy decision. Local synthetic confirmation is explicitly fictional and never substitutes for deployed approval. A helper can complete the reviewed authority step only within the assigned order; mailbox verification and payment do not establish parental authority by themselves.

Purchaser-only `/api/account/rights` requests require a mailbox-authenticated session plus Origin and CSRF checks. Checkout, helper, and viewer grants cannot export account data or request content removal. The bounded current-family export uses private/no-store JSON with a generic attachment filename and explicit scope/truncation metadata; it is not an exhaustive response covering provider records or every statutory access obligation. Removal delegates to the durable retention service: before submission it removes saved details while preserving the paid setup entitlement; after submission it removes content and cancels that production request. Removal is not an automatic customer-service refund claim, and already-owed refund obligations remain independently durable.


## Configured operator assertion adapter

`createConfiguredOperatorAccess` in [operator-oidc.ts](operator-oidc.ts) returns a verifier and policy only when staging/production has a complete private `OPERATOR_AUTH_CONFIG`. Construction makes no request. Absent, malformed, or synthetic-mode configuration returns no authority. The configured issuer, resource audience, subject/client allowlists, required scope, required ACR, freshness bounds, and fixed JWKS URL are explicit; a private approval reference records which deployment decision selected them.

The verifier uses the [RFC 9068 access-token profile](https://www.rfc-editor.org/rfc/rfc9068.html), including explicit `at+jwt` typing, issuer/audience validation, and a required signature. It accepts RS256 only and rejects ID tokens, symmetric/unsigned tokens, embedded keys, token-supplied key URLs, and unsupported critical headers. Key retrieval is bounded, uses only the configured same-origin HTTPS endpoint, and does not copy cookies, credentials, tokens, or request headers. Key refresh is single-flight with a short cache; refresh failure denies access instead of extending stale-key trust. These restrictions address the token-type confusion, algorithm and key-selection concerns in [RFC 8725](https://www.rfc-editor.org/rfc/rfc8725.html).

MFA requires a signed `amr` containing the registered [`mfa` value](https://www.rfc-editor.org/rfc/rfc8176.html), the exact reviewed `acr`, and a recent `auth_time`. That authentication timestamp is checked independently from token issuance: refreshing a token cannot reset its authentication freshness. The meaning of an ACR is an issuer/application agreement, and [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html) defines `auth_time` as the underlying authentication time. The actual issuer must demonstrably issue these claims only for the approved human MFA flow; the application cannot infer that from a vendor name or an arbitrary claim string.

The profile bounds both token lifetime and authentication age to at most five minutes, with an explicit small clock-skew policy. Expiry and MFA freshness are rechecked after key retrieval and signature verification. A bearer access token may be reused within its valid window; this adapter is not a login UI, token exchange, replay-proof transaction signature, token-revocation service, or account-provisioning system. The operator HTTP routes still own exact action authorization, Origin/CSRF behavior, private auditing, and any idempotency required by a privileged mutation.

[Operator fixture tests](../../tests/identity/operator-oidc.test.ts) use generated synthetic RSA keys and injected JWKS responses inside the Workers runtime. They cover forged signatures, inappropriate token types/algorithms/keys, actor/client/audience/scope boundaries, stale or refreshed MFA, expiry during fetch, bounded/cached key retrieval, failure and key rotation. They do not claim a real identity-provider enrollment or production MFA exercise.

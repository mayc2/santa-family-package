# Privacy and security

[Project overview](../README.md) · [Architecture](architecture.md) · [Acceptance criteria](acceptance-criteria.md)

## Status and scope

This document defines controls for a design-stage service. A running application, browser-storage inventory, provider account configuration, and legal entity have not been audited. Release requires implementation evidence and an assessment of the actual markets, purposes, recipients, and data flows.

US, English, and USD are planning assumptions. They do not establish an exemption from privacy rules. The commercial product uses adult purchasing and setup, while its private presentation is intended for family viewing. Both surfaces belong in the assessment.

## Data boundaries

| Purpose | Minimum data | Boundary |
| --- | --- | --- |
| Purchase and recovery | Adult email, opaque order ID, payment reference, policy version | Billing and personalization remain separate. |
| Personalization | Child display name or nickname; optional age band, pronunciation, interest, achievement, or bounded pasted letter | Collection follows the required adult-authority or parental-permission gate. |
| Production | Minimum validated context or approved script | No buyer email, billing details, access tokens, or unrelated family records in model or speech requests. |
| Family presentation | Completed assets and scoped access state | No purchasing, refund, operator, or helper privileges. |
| Diagnostics | Redacted events, bounded metrics, opaque references | No child content, email addresses, cookies, credentials, or full private URLs. |
| Financial retention | Records required for payment reconciliation, disputes, accounting, and applicable law | Child content is not retained merely because a payment record must remain. |

The service excludes exact birth dates, home and school addresses, photos, child voice recordings, child accounts, and direct child messaging. Free-text fields have strict length and schema limits and discourage sensitive personal information. Optional inputs remain optional.

The buyer and a legally responsible parent may be different people. Email OTP demonstrates mailbox control. Payment establishes a purchase. Neither automatically establishes parental authority or satisfies a legally required verifiable parental consent method.

## Applicability and lawful basis

The release record must identify the entity, establishments, target markets, marketing activity, and applicable privacy and consumer rules.

- GDPR territorial scope depends on establishment and relevant targeting or monitoring. Public accessibility alone does not establish targeting. See [EDPB territorial-scope guidance](sources.md#22-gdpr-territorial-scope).
- Each processing purpose needs its own documented legal basis. An adult purchase contract does not automatically resolve the basis for processing a child's information. See [children and lawful basis](sources.md#23-children-and-lawful-basis).
- Article 8's age rule concerns consent-based information-society services offered directly to children; it is not a universal rule for all records about children. Country thresholds and the actual service matter.
- An in-scope UK child service requires consideration of the [Children's Code](sources.md#25-ico-childrens-code), including high privacy defaults and a child-focused impact assessment.
- The US service requires a [COPPA assessment](sources.md#29-updated-coppa-rule), including persistent identifiers and any internal-operations exception. Adult entry of personalization and the absence of child email do not settle every obligation.

Where parental verification is required, child details cannot be collected before that requirement is satisfied. A grandparent can still purchase an entitlement and delegate setup to an appropriate adult. An ordinary authorization checkbox is not presented as a substitute for a required verification method.

## Cookies and browser storage

Version one uses essential storage and access only. Marketing pixels, retargeting, session replay, social widgets, third-party analytics SDKs, and advertising-platform matching are outside the baseline. Fonts and static presentation assets are served from controlled origins. Email open and click tracking are disabled.

| Proposed item | Intended function | Boundary |
| --- | --- | --- |
| Adult session | Authenticated adult portal | Host-only, Secure, HttpOnly, explicit SameSite policy, finite idle and absolute limits |
| Checkout-return state | Limited access to the newly purchased order in the originating browser | Random nonce; short validity; no access to previous orders sharing the typed email |
| Viewer session | Read-only presentation access | Separate origin, revocable scope, bounded by artifact expiry |
| CSRF state | Bind state-changing requests to the session | Framework-supported tokens and Origin validation |
| Provider storage | Hosted Checkout, eligible wallets, and required security features | Inventory the actual configuration; no blanket essential classification for a vendor |
| Child draft storage in localStorage or IndexedDB | None | Drafts persist in authorized server storage |
| Optional tracking preferences | Absent in the initial baseline | Any future optional feature requires an applicable choice and withdrawal design |

A consent banner may be unnecessary only when every deployed storage/access use qualifies for the applicable exemption. Clear privacy and storage information remains required. The inventory must record actual names, domains, purposes, recipients, and lifetimes across landing, login, checkout, setup, viewing, playback, and support. Source-code inspection alone is insufficient.

The UK has a narrow statistical/service-improvement exception with conditions; this design does not depend on it. Cookieless, server-side, or hashed attribution is not automatically exempt. [ICO and EDPB storage/tracking references](sources.md#24-cookies-and-other-tracking).

Pilot reporting uses operational counts, aggregate advertising spending, and optional adult-entered source or promo information. It does not reconstruct an individual visitor's advertising journey. A later tracking integration is a separate feature and legal assessment.

## Authorization and application controls

| Threat | Required control | Verification |
| --- | --- | --- |
| Cross-family access | Authorize every order, revision, object, metadata, HEAD, range, and download request | Two-family tests, altered IDs, revoked links, and cache isolation |
| Leaked capabilities | Separate buyer, helper, and viewer scopes; high-entropy tokens; hashes at rest; revocation | Preview requests cannot consume invitations; derived sessions lose access after revocation |
| OTP replay and flooding | Short expiry, atomic single use, bounded attempts, and shared throttles | Concurrent redemption, resend-budget, and multi-worker tests |
| Checkout identity confusion | Server-owned price and a limited browser-bound grant | Entering another buyer's email reveals only the newly purchased order |
| Webhook forgery and replay | Raw-body signature verification, durable inbox, deduplication, reconciliation | Forged bodies, duplicate and reordered events, and interrupted writes |
| Duplicate refunds | Unique permanent refund obligation, guarded state transitions, provider idempotency | Concurrent checks, ambiguous provider response, later retries, and disputes |
| CSRF, framing, and script injection | Origin checks, correct CSRF semantics, exact CORS, restrictive CSP, HTTPS, and MIME controls | Hostile-origin mutations, framing, escaped content, and legitimate payment return |
| Prompt/content injection and SSRF | Model receives no tools; strict output schema; escaped text; constructed SSML; fixed provider destinations | Malicious scripts, XML, embedded links, and attempts to access internal resources |
| Privilege escalation | Purchaser, helper, viewer, and operator permissions enforced server-side | Helpers cannot change ownership or move money; viewers cannot call adult APIs |
| Operator compromise | Separate operator identity, strong MFA, least privilege, limited credentials | Binding/permission review and rotation/revocation exercise |
| Telemetry leakage | Allowlisted fields and restricted diagnostic access | Synthetic sentinel search across logs, traces, workflows, provider records, and metadata |
| Restoration or supply-chain failure | Payment reconciliation, session invalidation, deletion replay, restricted CI secrets | Restore before a deletion and exercise an untrusted change |

R2 remains private. Personalized responses use private/no-store behavior and are not put into public shared caches. The viewer deployment has no payment, generation, or email credentials. A separate hostname is not itself an authorization boundary.

Private links can be forwarded by their holders, and downloaded files can be copied. Product language must accurately describe this limitation. A separate family domain reduces accidental exposure to commercial pages but cannot guarantee that the commercial relationship remains undiscoverable.

Engineering references: [OWASP and Stripe](sources.md#33-security-engineering-references).

## Providers and transfers

| Provider | Approved data class | Required evidence |
| --- | --- | --- |
| Cloudflare | Minimal order records, private assets, redacted execution state | Applicable DPA/subprocessors; explicit resource jurisdictions where required; separate assessment of HTTP execution and other service data |
| AWS Bedrock | Minimum approved text context | Selected model/region compatibility with restrictive retention mode; invocation logging disabled; restricted permission to weaken policy |
| AWS Polly | Minimum approved narration | Effective AI service-improvement opt-out; approved voice and applicable terms; operational-retention assessment |
| Resend | Adult email, neutral status, authenticated adult-portal link | Tracking disabled; US storage and retention recorded; no child scripts or long-lived viewer credentials |
| Stripe | Adult payment/billing data and opaque order reference | Hosted-payment integration scope, webhook verification, merchant PCI responsibilities, and processor/controller roles |

Cloudflare D1, R2, and Workflows provide resource-specific jurisdiction controls. Location hints and resource placement do not establish end-to-end regional processing. The low-cost hosting baseline does not include a blanket EU-only processing guarantee. [Cloudflare contracts and location](sources.md#26-cloudflare-contracts-and-location).

Resend's documented US storage is distinct from its sending-region selection. Its email/log retention, backup period, and support-assisted early deletion belong in the provider register. Optional inbox or AI features remain disabled unless separately reviewed. [Resend privacy](sources.md#27-resend-privacy).

Bedrock retention configuration must be tested in the actual account, project, region, and model combination. An unconfigured region or project override must not silently weaken policy. Polly's improvement opt-out is distinct from zero operational retention. Region/provider fallback cannot send child information to an unreviewed destination. [Bedrock controls](sources.md#16-bedrock-data-controls) and [Polly policy](sources.md#17-polly-and-aws-data-use-opt-out).

International transfers require the applicable recipient roles, contracts, subprocessors, and transfer mechanism. Where applicable, verify covered participation in an adequacy framework or complete the assessment supporting contractual safeguards. A DPA or region selector alone does not establish compliance. [Transfer routes](sources.md#34-international-transfer-routes).

## Retention, deletion, and restoration

| Record class | Proposed handling |
| --- | --- |
| Inactive child draft | Delete after 90 days of inactivity; preserve the minimal paid entitlement |
| Completed assets and viewing access | 90 days after initial readiness, disclosed before purchase |
| Failed/partial production with no ready package | Delete within seven days after the terminal decision; financial reconciliation does not require the child content |
| Application diagnostics | Seven-day redacted baseline, with separately justified incident evidence |
| Payment and accounting records | Separate retention required by the actual legal and commercial obligations |
| Deletion manifest | Minimal protected record outside the database's restore boundary, retained long enough to reapply later deletions |

Deletion covers drafts, objects, orphaned outputs, workflow copies, and relevant metadata. Provider and backup aging must be documented. Legal holds are limited, recorded, and purpose-specific.

Restoring an earlier database snapshot cannot silently restore deleted child content or usable old login codes. Recovery invalidates sessions/capabilities, deletes restored OTP records, reconciles financial state, and reapplies deletions from the independently retained manifest before reopening access. Detailed recovery behavior is in [Operations](operations.md).

## Rights, incidents, and commercial terms

Rights requests use the adult portal and a defined contact route, with proportionate authority verification. Buyer identity and parental authority are distinct. GDPR response periods and extensions apply where the service is in scope. Financial retention does not justify retaining unrelated personalization data. [Rights guidance](sources.md#30-data-rights-and-breach-handling).

The incident runbook covers containment, credential/link revocation, preservation of necessary evidence, exposure assessment, notification decisions, and restoration. GDPR-reportable breaches generally have a 72-hour supervisory-notification requirement; risk thresholds and applicable individual notification are part of the assessment. A commercial refund does not resolve a privacy incident. [Breach guidance](sources.md#30-data-rights-and-breach-handling).

An unfinished checklist does not trigger an inactivity refund. Valid statutory cancellation rights remain a separate matter. EU/UK digital-content supply may require specific early-supply consent, acknowledgment, and confirmation; personalization is not assumed to eliminate withdrawal rights. [Digital-content cancellation](sources.md#31-digital-content-cancellation-rights).

Adult-facing information explains the fictional, digitally generated nature of the package without claiming a human performer. Applicable AI-transparency and provenance duties must be assessed for the selected text/audio implementation and markets. The creative context is not treated as a universal exemption. [AI transparency](sources.md#32-ai-transparency).

Receipts, access messages, and bounded checklist reminders remain transactional. Future seasonal marketing is a separate adult choice and workflow. [Email classification](sources.md#35-transactional-and-promotional-email).

## Release evidence

Paid release requires an approved market/entity record; lawful-basis and authority assessment; required notices and terms; vendor/transfer register; tested retention and deletion; measured storage inventory; authorization and abuse tests; tested financial recovery; and incident ownership. Each item maps to [Acceptance criteria](acceptance-criteria.md).

Production risk thresholds, incident workarounds, and active credentials remain outside the public documentation. Customer-facing entitlements, limitations, and refund rights remain clear. A small exception queue is required for disputes, privacy requests, and ambiguous incidents.

# Product requirements

Status: design baseline, 28 November 2026. Implementation, provider evaluation, and launch validation are pending.

Santa Family Package is a prepaid digital experience for families. An adult purchases one package, completes or delegates a short personalization checklist, and receives a private presentation with downloadable letters, certificates, and audio. The purchase creates an entitlement; valid checklist submission starts production.

An unfinished checklist remains paid and resumable. Inactivity does not start a production deadline, cancel the entitlement, or trigger an automatic refund. Outstanding purchases remain fulfillment obligations.

## Scope and proposed offer

Payment before personalization, a single family offer, adult-managed access, and automated refunds for verified service failures are the core design. Price, child count, access period, correction allowance, language, launch market, and delivery timing are proposed defaults. They become customer commitments only after validation and policy approval.

| Item | Proposed baseline |
| --- | --- |
| Price | One payment of USD 9.99 |
| Family size | One to four children; count selected after purchase |
| Letter | One printable letter per child, approximately 180–220 words |
| Certificate | One North Pole certificate per child |
| Audio | One 45–90-second stock-voice companion message per child; a separate short script rather than a full reading of the letter |
| Presentation | A private family presentation with a distinct page or tab for each child |
| Downloads | PDF letters/certificates and MP3 audio |
| Correction | One customer correction round per order within seven days of initial readiness |
| Availability | Completed files and viewing links available for 90 days after initial readiness |
| Initial market | US-first planning assumption, English, USD; actual entity and selling markets remain launch decisions |

The first version uses one visual template and one approved voice. Physical mail, live chat, video, photo uploads, OCR, voice cloning, subscriptions, unlimited regeneration, and child mailboxes are outside scope.

## Personalization inputs

Child count, a display name or nickname for each child, and the applicable adult-authority confirmation are required. Broad age band, pronunciation hint, one interest, one achievement, and pasted letter text are optional.

| Field | Proposed public input limit |
| --- | --- |
| Display name | 60 characters |
| Pronunciation hint | 80 characters |
| Interest | 160 characters |
| Achievement | 160 characters |
| Pasted letter | 1,000 characters per child |

Validation covers total request size, Unicode handling, supported fonts, and field structure. Optional fields have an explicit skip action. Collection notices discourage sensitive health or family information and unnecessary identifying details.

No child email, exact date of birth, home or school address, photograph, or voice sample is collected. Before child details are entered, the flow must satisfy the authority or parental-permission requirements determined for the actual market and service. Payment and email OTP establish neither parental responsibility nor any legally required verifiable parental consent by themselves. See [privacy and security](privacy-and-security.md).

The finished package uses the correct display name and at least one supplied, validated personalization detail when available. Content must not promise gifts, imply surveillance, threaten a child, rank siblings, or invent intimate facts. Pasted text is context rather than a promise to fulfill or answer every wish. Fallback content must meet the same personalization and asset requirements as the primary path.

## Purchase flow

### Storefront

The storefront presents a static sample, complete inclusions, total price, child limit, input requirements, correction allowance, access period, and delivery rule. Personalization after payment is stated before checkout. No personalized generation occurs before confirmed payment.

The initial conversion path collects only the purchaser email and billing information required for payment and applicable tax. A grandparent can buy without knowing a child's or parent's email address. The purchased entitlement belongs to the purchaser until resolved under the disclosed policy.

### Payment confirmation

Hosted Stripe Checkout handles payment. Server-side records select product, price, currency, and entitlement. The return page reads verified payment state; a success URL alone is insufficient. Signed webhooks and reconciliation establish durable payment facts. See [Stripe Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment).

The same browser may continue into its new order using a limited checkout-return grant bound to a server-created session and a browser-held random nonce. A typed checkout email is not proof of mailbox ownership. This grant cannot expose earlier orders associated with that email or transfer an existing account. Access from another device requires the appropriate adult authentication.

### Santa's Helper checklist

| Step | Required behavior |
| --- | --- |
| Family | Select the included number of children and enter display names; keep the full family summary visible |
| Notes for Santa | Collect optional personalization, explain excluded information, and provide a skip action |
| Check details | Present all selected details for review, show authority confirmation and production terms, and allow edits |
| Submit | Accept one immutable revision, record its deadline, and show the actual preparation state |

Valid draft changes autosave with an accurate saved indicator. Failed saves remain visibly unsaved. Concurrent edits produce a recoverable version conflict. Repeated submission returns the existing accepted revision rather than creating another package.

The order remains recoverable if the browser closes after payment or submission. Production depends on durable server state rather than an open page.

## Adult setup sharing

The paid confirmation screen offers immediate personalization or setup sharing with another adult. The purchaser can copy an invitation into an existing conversation; recipient email is unnecessary at purchase.

An invited helper can edit the assigned draft, submit it, and review its package. The helper cannot see billing information, change ownership, or authorize financial refunds. The purchaser can revoke access. Invitation claiming and submission must be safe under concurrent requests, and GET requests or messaging previews must not consume invitations.

An initial access message is followed by at most two incomplete-checklist reminders, proposed for one and seven days after purchase, with reminder opt-out. The dashboard describes the order as paid with personalization remaining. Reminders do not imply expiry or cancellation.

## Delivery, corrections, and refunds

The service has two obligations: usable access to the paid checklist and production of the complete submitted package by its recorded deadline.

The proposed outer production deadline is 30 minutes after valid submission, with a normal target below five minutes. Both values require measurement before advertising. Readiness means every promised file is validated and accessible in the adult portal. Email acceptance or an email open does not prove readiness.

| Situation | Designed response |
| --- | --- |
| Paid, unfinished checklist | Preserve the entitlement, allow resuming or delegated setup, and apply bounded reminders |
| Unrecoverable setup-access defect | Enter the verified service-failure path |
| Complete package misses its recorded deadline | Create a full-refund obligation; later completion does not erase it |
| Promised asset missing | Keep the revision incomplete; retry within the budget and deadline, then apply failure policy |
| Notification bounce | Preserve portal access and offer authenticated contact recovery/resend |
| Buyer typo or preference change | Use the included correction round |
| Objective service defect | Repair without consuming the customer correction allowance; apply the deadline/refund policy |
| Ambiguous quality complaint | Offer supported correction/help, then an exception review if unresolved |
| Valid statutory cancellation request | Apply the relevant consumer rights and disclosed terms |

An accepted customer correction receives a separate proposed 30-minute deadline. A verified objective defect starts the proposed repair window when confirmed. Missing either accepted revision deadline creates the applicable order-level refund obligation without resetting the original facts. The previous complete package remains available until a complete matching replacement is published.

After refund eligibility, new billable production stops. A complete package already produced, or completed by work already in flight, may remain available as goodwill under the access policy. Additional billable work must not start merely to finish a refunded package. [Operations](operations.md) defines reconciliation and financial safeguards.

The no-inactivity-refund rule does not override statutory withdrawal or refund rights. A future inability to honor unused purchases is an explicit service-closure or fulfillment problem, not an inactivity policy.

## Interface and presentation

| Surface | Information hierarchy |
| --- | --- |
| Storefront | Sample, inclusions, price, next steps, delivery rule, purchase action |
| Paid confirmation | Payment reference, checklist action, resume explanation, optional adult invitation |
| Checklist | Four-step progress, one focused task, family summary, saved state, local validation |
| Preparation | Actual stage, submission time, ready-by time, failure remedy; no fabricated progress percentages |
| Adult package | Review, child-specific assets, correction, downloads, separate presentation-sharing controls |
| Help | Access recovery, notification resend, detail correction, delivery check, refund status, exception contact |
| Operator | Redacted exceptions, obligations, money, and service health |

The visual direction uses warm cream `#FFF8EC`, deep green `#174C3C`, cranberry `#A92A31`, and dark body text `#24332D`. Decorative handwriting is restricted to short headings or a signature. Forms and letters use readable typography; large animation and video are unnecessary before checkout.

The adult interface uses a restrained helper theme with plain operational language. Mobile layouts use a single column, generous targets, persistent progress, and a back action that preserves data. Errors explain recovery.

The separate Santa presentation shows an envelope, name greeting, letter, tap-to-play audio, and certificate. It contains no payment controls, receipts, prices, order administration, affiliate tags, or marketing scripts. Audio never autoplays, and the written letter remains available.

The bare viewer domain and expired links show generic North Pole content and refer back to the responsible adult. They do not redirect to the storefront. Link previews omit child details. Required operator, privacy, and applicable AI information remains accurate and accessible. Separate domains reduce accidental commercial exposure but cannot guarantee that a determined visitor will not discover the service's origin.

## Accessibility and validation

The target is [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/): keyboard access, visible focus, labeled inputs, useful error summaries, sufficient contrast, reduced-motion support, and semantic structure. Mobile Safari and Chrome validation includes checkout return, OTP, draft saving, audio playback, and downloads.

Printable PDFs and downloaded audio support offline presentation. Filenames and document metadata exclude purchaser emails, internal job identifiers, and payment details. Release verification is defined in [acceptance criteria](acceptance-criteria.md).

## Related documents

- [Architecture](architecture.md)
- [Data model and API contracts](data-and-api.md)
- [Operations and refunds](operations.md)
- [Privacy and security](privacy-and-security.md)
- [Economics](economics.md)
- [Implementation plan](implementation-plan.md)
- [Project overview](../README.md)

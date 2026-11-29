# Provider boundaries

Provider calls are narrow, server-owned operations. No adapter accepts an arbitrary
endpoint, payment destination, HTML body, SSML document, or tool invocation from
the customer. Adapters return `accepted`, `failed`, or `unknown`; a connection
failure never proves that an operation was not accepted.

The order ledger owns durable idempotency, leases, spending limits, and the
evidence needed for reconciliation. A provider cache is not an order ledger.
The in-memory fixture providers are intended for isolated tests. HTTP fixture
checkout state is persisted separately in D1.

## Generation

`createGenerationProviders` selects deterministic fixtures only when synthetic
mode uses local or `.invalid` origins. Staging and production require these
private deployment settings:

- `GENERATION_APPROVAL_VERSION`, identifying the approved provider, retention,
  model, voice, and quality decision.
- `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and an optional
  `AWS_SESSION_TOKEN`.
- `BEDROCK_MODEL_ID`, `BEDROCK_PROJECT_ID` (never the implicit default project),
  `POLLY_VOICE_ID`, and `POLLY_ENGINE`.
- Positive integer `TEXT_COST_UPPER_BOUND_MICROS` and
  `SPEECH_COST_UPPER_BOUND_MICROS`, in millionths of a US dollar per attempt.

The Bedrock adapter sends one bounded child record to Converse with a fixed
system prompt and no tools. The Polly adapter sends bounded plain text to a
configured voice and checks the returned MP3 frame structure and duration. Each
call has a 30-second timeout, forbids redirects, and performs one HTTP request.
AWS request signing uses `AwsClient.sign`; its retrying `fetch` helper is not used.
Neither operation supplies persistent provider idempotency, so a distinct
durable attempt must be reserved before a call.

Output schemas enforce field identity, required details, word counts, and a set
of prohibited claim patterns. Those checks do not establish comprehensive
semantic safety, voice quality, pronunciation quality, or data retention.
Representative human quality review and current account-specific processing
terms remain release gates. Provider usage is charged conservatively against
the configured upper bound until authoritative cost evidence is available.

## Transactional email

`createEmailProvider` builds a transport without contacting the provider. Missing
configuration makes `send` return `not_configured`; it does not need to block an
existing authenticated session from being read.

The required settings are `EMAIL_APPROVAL_VERSION`, `EMAIL_TRACKING_DISABLED`
equal to `true`, `RESEND_API_KEY`, `EMAIL_FROM`, a valid HTTPS `ADULT_ORIGIN`, and a
positive integer `EMAIL_COST_UPPER_BOUND_MICROS`. The approval record must verify
that provider tracking is actually disabled. The flag records that decision; it
does not change a provider dashboard setting.

The server resolves the opaque recipient ID to the purchaser's mailbox. Fixed
plain text templates support access, readiness, refunds, optional reminders,
retention notices, access-expiry notices, and one-time codes. There are no child details, attachments,
presentation capability links, or arbitrary email bodies. One-time codes appear
only in the email request and never in the returned provider outcome.

Resend idempotency keys last 24 hours. They are a short-term retry safeguard;
durable notification state must prevent blind resends after that window. Each
send adds an `action_key` tag containing a reversible base64url encoding of the
opaque operation key. A verified webhook can therefore reconcile an accepted
request even if its HTTP response was lost. This tag must never contain an email
address, child detail, or bearer token.

`verifyResendWebhook` verifies the exact raw body using the Svix HMAC format,
bounded headers, and a five-minute timestamp window before parsing JSON. It
accepts `email.delivered` and `email.bounced` only. Configure that event selection
at the provider. The returned event contains only bounded operational IDs, the
event hash, state, and occurrence time. A durable inbox must reject duplicate or
conflicting event IDs, and the resolved action must match an existing notification
and its provider reference. Neither a delivery event nor a bounce determines
refund eligibility.

## Artifacts

PDFs use a fixed one-page template, embedded Noto Sans, deterministic metadata,
bounded text, and early glyph validation. The font source and license are in
[fonts/README.md](../rendering/fonts/README.md). Arbitrary uploaded PDFs are not
part of this product.

The R2 adapter uses conditional immutable writes and validates MIME type,
checksums, parsed document shape, audio framing, and provenance. A complete
manifest requires the letter, certificate, and MP3 for every expected child.
Reading an object successfully is storage verification, not user authorization;
the adult and presentation gateways enforce access separately.

Synthetic audio is a real, deterministic MP3 containing a quiet tone. Its
`synthetic-fixture` provenance is rejected by production artifact validation.
The fixture is not evidence of voice or pronunciation quality. See
[fixture provenance](fixtures/README.md).

## Primary contracts

- [Bedrock Converse](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html)
- [Polly SynthesizeSpeech](https://docs.aws.amazon.com/polly/latest/APIReference/API_SynthesizeSpeech.html)
- [aws4fetch request signing](https://github.com/mhart/aws4fetch)
- [Resend Send Email](https://resend.com/docs/api-reference/emails/send-email)
- [Resend idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys)
- [Resend webhook verification](https://resend.com/docs/webhooks/verify-webhooks-requests)
- [Svix manual verification and published test vector](https://docs.svix.com/receiving/verifying-payloads/how-manual)
- [Resend event tag contract](https://resend.com/changelog/webhook-event-visibility)
- [R2 conditional writes and checksums](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)

These contracts were checked on 2026-11-28. Tests use synthetic HTTP responses
and never require live credentials or provider calls.

# Sources

[Project overview](../README.md)

Official documentation and pricing reviewed on **28 November 2026**. Prices, limits, product capabilities, and regulatory guidance can change. Deployment requires verification against the actual account, region, plan, markets, and data flows.

Architecture choices, workload estimates, and proposed policies are project decisions. Source links do not establish that an implementation has passed its release gates.

## 1 Cloudflare Workers pricing

Paid base, request/CPU allowance, static assets and spending controls.

- [https://developers.cloudflare.com/workers/platform/pricing/](https://developers.cloudflare.com/workers/platform/pricing/)

## 2 Cloudflare D1 pricing

Rows read/written and storage allowances.

- [https://developers.cloudflare.com/d1/platform/pricing/](https://developers.cloudflare.com/d1/platform/pricing/)

## 3 Cloudflare R2 pricing

Standard storage, operation costs, billing rounding and egress.

- [https://developers.cloudflare.com/r2/pricing/](https://developers.cloudflare.com/r2/pricing/)

## 4 Cloudflare Workflows pricing

Durable steps/state metering, including billing after August 2026.

- [https://developers.cloudflare.com/workflows/reference/pricing/](https://developers.cloudflare.com/workflows/reference/pricing/)

## 5 Runtime and Workflow limits

Memory, background lifetime, step payload and execution limits.

- [https://developers.cloudflare.com/workers/platform/limits/](https://developers.cloudflare.com/workers/platform/limits/)

- [https://developers.cloudflare.com/workflows/reference/limits/](https://developers.cloudflare.com/workflows/reference/limits/)

## 6 Private object delivery

Public-bucket implications and presigned URL/custom-domain limitation.

- [https://developers.cloudflare.com/r2/buckets/public-buckets/](https://developers.cloudflare.com/r2/buckets/public-buckets/)

- [https://developers.cloudflare.com/r2/api/s3/presigned-urls/](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)

## 7 D1 correctness and recovery

Batch transactions, database limits and included point-in-time recovery.

- [https://developers.cloudflare.com/d1/worker-api/d1-database/](https://developers.cloudflare.com/d1/worker-api/d1-database/)

- [https://developers.cloudflare.com/d1/platform/limits/](https://developers.cloudflare.com/d1/platform/limits/)

- [https://developers.cloudflare.com/d1/reference/time-travel/](https://developers.cloudflare.com/d1/reference/time-travel/)

## 8 Vercel hosting and Workflows

Pro pricing and native durable Workflow meters.

- [https://vercel.com/docs/plans/pro-plan](https://vercel.com/docs/plans/pro-plan)

- [https://vercel.com/docs/workflows/pricing](https://vercel.com/docs/workflows/pricing)

## 9 Neon pricing

Usage-based compute/storage and scale-to-zero tradeoffs.

- [https://neon.com/pricing](https://neon.com/pricing)

## 10 AWS usage-priced alternatives

Representative Lambda and transactional-email pricing.

- [https://aws.amazon.com/lambda/pricing/](https://aws.amazon.com/lambda/pricing/)

- [https://aws.amazon.com/ses/pricing/](https://aws.amazon.com/ses/pricing/)

## 11 Resend pricing

Pro monthly fee, included email volume, overage and free daily limit.

- [https://resend.com/pricing](https://resend.com/pricing)

## 12 Stripe payment and refund behavior

US domestic pricing, verified fulfillment, retained fees, refund lifecycle and idempotency limits.

- [https://stripe.com/pricing](https://stripe.com/pricing)

- [https://docs.stripe.com/checkout/fulfillment](https://docs.stripe.com/checkout/fulfillment)

- [https://docs.stripe.com/refunds](https://docs.stripe.com/refunds)

- [https://docs.stripe.com/api/idempotent_requests](https://docs.stripe.com/api/idempotent_requests)

## 13 Better Auth

Email OTP configuration and available D1 adapter integration.

- [https://better-auth.com/docs/plugins/email-otp](https://better-auth.com/docs/plugins/email-otp)

- [https://better-auth.com/docs/adapters/other-relational-databases](https://better-auth.com/docs/adapters/other-relational-databases)

## 14 FTC COPPA guidance

Parent/adult collection distinction and child-directed service obligations; apply to the actual design.

- [https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions](https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions)

## 15 Nova model and planning price

Model lifecycle/capabilities and official AWS token-price example; region quotation still required.

- [https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-2-lite.html](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-2-lite.html)

- [https://aws.amazon.com/blogs/machine-learning/pair-nova-2-lite-with-claude-for-cost-optimized-document-processing/](https://aws.amazon.com/blogs/machine-learning/pair-nova-2-lite-with-claude-for-cost-optimized-document-processing/)

## 16 Bedrock data controls

Retention policy, model-specific abuse handling and invocation logging defaults.

- [https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html)

- [https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html](https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html)

- [https://docs.aws.amazon.com/bedrock/latest/userguide/model-invocation-logging.html](https://docs.aws.amazon.com/bedrock/latest/userguide/model-invocation-logging.html)

## 17 Polly and AWS data-use opt-out

Neural pricing, output reuse, child-directed applications and effective account policy.

- [https://aws.amazon.com/polly/pricing/](https://aws.amazon.com/polly/pricing/)

- [https://aws.amazon.com/polly/faqs/](https://aws.amazon.com/polly/faqs/)

- [https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_ai-opt-out_all.html](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_ai-opt-out_all.html)

- [https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_effective.html](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_effective.html)

## 18 OpenAI under-18 and retention guidance

Under-13 personal-data constraint and approval-based retention controls.

- [https://developers.openai.com/api/docs/guides/safety-checks/under-18-api-guidance](https://developers.openai.com/api/docs/guides/safety-checks/under-18-api-guidance)

- [https://developers.openai.com/api/docs/guides/your-data](https://developers.openai.com/api/docs/guides/your-data)

## 19 Accessibility target

W3C Web Content Accessibility Guidelines 2.2.

- [https://www.w3.org/TR/WCAG22/](https://www.w3.org/TR/WCAG22/)

## 20 OpenTelemetry export

Cloudflare OTLP destination and supported telemetry documentation.

- [https://developers.cloudflare.com/observability/export/opentelemetry/](https://developers.cloudflare.com/observability/export/opentelemetry/)

## 21 Domain planning rate

Porkbun .com listing; standard nonpremium domain illustration.

- [https://porkbun.com/products/domains/com](https://porkbun.com/products/domains/com)

## 22 GDPR territorial scope

EDPB guidelines on establishment, targeting and monitoring.

- [https://www.edpb.europa.eu/system/files/documents/files/file1/edpb_guidelines_3_2018_territorial_scope_after_public_consultation_en_1.pdf](https://www.edpb.europa.eu/system/files/documents/files/file1/edpb_guidelines_3_2018_territorial_scope_after_public_consultation_en_1.pdf)

## 23 Children and lawful basis

ICO guidance on contract, legitimate interests, consent and parental responsibility.

- [https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/childrens-information/children-and-the-uk-gdpr/how-do-the-lawful-bases-apply-to-children-s-personal-information](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/childrens-information/children-and-the-uk-gdpr/how-do-the-lawful-bases-apply-to-children-s-personal-information)

## 24 Cookies and other tracking

Current ICO exceptions, including the 2026 statistical exception; EDPB technical scope includes tracking URLs and pixels.

- [https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guidance-on-the-use-of-storage-and-access-technologies/what-are-the-exceptions/](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guidance-on-the-use-of-storage-and-access-technologies/what-are-the-exceptions/)

- [https://www.edpb.europa.eu/system/files/documents/2024-10/edpb_guidelines_202302_technical_scope_art_53_eprivacydirective_v2_en_0.pdf](https://www.edpb.europa.eu/system/files/documents/2024-10/edpb_guidelines_202302_technical_scope_art_53_eprivacydirective_v2_en_0.pdf)

## 25 ICO Children's Code

High privacy defaults, minimization, transparency and child-focused impact assessment.

- [https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/childrens-information/childrens-code-guidance-and-resources/age-appropriate-design-a-code-of-practice-for-online-services/code-standards/](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/childrens-information/childrens-code-guidance-and-resources/age-appropriate-design-a-code-of-practice-for-online-services/code-standards/)

## 26 Cloudflare contracts and location

DPA and resource-specific jurisdictions; global execution and Enterprise localization remain separate considerations.

- [https://www.cloudflare.com/cloudflare-customer-dpa/](https://www.cloudflare.com/cloudflare-customer-dpa/)

- [https://developers.cloudflare.com/d1/configuration/data-location/](https://developers.cloudflare.com/d1/configuration/data-location/)

- [https://developers.cloudflare.com/r2/reference/data-location/](https://developers.cloudflare.com/r2/reference/data-location/)

- [https://developers.cloudflare.com/workflows/reference/data-location/](https://developers.cloudflare.com/workflows/reference/data-location/)

- [https://developers.cloudflare.com/data-localization/](https://developers.cloudflare.com/data-localization/)

## 27 Resend privacy

US storage, sending-region distinction, retention, deletion and AI/subprocessor disclosures.

- [https://resend.com/security/gdpr](https://resend.com/security/gdpr)

## 28 Stripe privacy and PCI

Processor/controller roles, transfer information and merchant responsibilities for hosted payment tools.

- [https://stripe.com/legal/privacy-center](https://stripe.com/legal/privacy-center)

- [https://support.stripe.com/questions/what-is-pci-compliance](https://support.stripe.com/questions/what-is-pci-compliance)

## 29 Updated COPPA rule

FTC final-rule summary and current parental-consent regulation; consult the amended rule rather than relying only on older FAQs.

- [https://www.ftc.gov/news-events/news/press-releases/2025/01/ftc-finalizes-changes-childrens-privacy-rule-limiting-companies-ability-monetize-kids-data](https://www.ftc.gov/news-events/news/press-releases/2025/01/ftc-finalizes-changes-childrens-privacy-rule-limiting-companies-ability-monetize-kids-data)

- [https://www.govinfo.gov/content/pkg/CFR-2026-title16-vol1/xhtml/CFR-2026-title16-vol1-sec312-5.html](https://www.govinfo.gov/content/pkg/CFR-2026-title16-vol1/xhtml/CFR-2026-title16-vol1-sec312-5.html)

## 30 Data rights and breach handling

EDPB small-business guidance on requests, exceptions and breach notification thresholds.

- [https://www.edpb.europa.eu/sme/find-practical-info/faq_en](https://www.edpb.europa.eu/sme/find-practical-info/faq_en)

- [https://www.edpb.europa.eu/sme/assess-the-risks/data-breaches_en](https://www.edpb.europa.eu/sme/assess-the-risks/data-breaches_en)

## 31 Digital-content cancellation rights

EU consumer guidance and UK regulation on early supply, consent, acknowledgment and confirmation.

- [https://europa.eu/youreurope/citizens/consumers/shopping/guarantees/faq/](https://europa.eu/youreurope/citizens/consumers/shopping/guarantees/faq/)

- [https://www.legislation.gov.uk/uksi/2013/3134/regulation/37?timeline=false](https://www.legislation.gov.uk/uksi/2013/3134/regulation/37?timeline=false)

## 32 AI transparency

European Commission Article 50 text and current implementation FAQs.

- [https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-50?full=1](https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-50?full=1)

- [https://digital-strategy.ec.europa.eu/en/faqs/transparency-obligations-under-article-50-ai-act](https://digital-strategy.ec.europa.eu/en/faqs/transparency-obligations-under-article-50-ai-act)

## 33 Security engineering references

OWASP authentication, authorization, session, header and SSRF controls; Stripe signed webhook handling.

- [https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)

- [https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)

- [https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)

- [https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html](https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html)

- [https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)

- [https://docs.stripe.com/webhooks](https://docs.stripe.com/webhooks)

## 34 International transfer routes

EU adequacy decisions and ICO guidance on the separate UK DPF Extension and contractual-transfer assessment.

- [https://commission.europa.eu/law/law-topic/data-protection/international-dimension-data-protection/adequacy-decisions_en](https://commission.europa.eu/law/law-topic/data-protection/international-dimension-data-protection/adequacy-decisions_en)

- [https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/international-transfers/adequacy-regulations/how-does-the-uk-extension-to-the-eu-us-data-privacy-framework-work/](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/international-transfers/adequacy-regulations/how-does-the-uk-extension-to-the-eu-us-data-privacy-framework-work/)

## 35 Transactional and promotional email

FTC guide distinguishing transactional messages from commercial email; regional marketing rules also require review.

- [https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business)

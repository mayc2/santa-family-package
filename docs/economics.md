# Economics

[Project overview](../README.md) · [Cost workbook](../artifacts/Santa_Cost_Model.xlsx) · [Operations](operations.md)

## Model boundary

The workbook models the eventual contribution of a sales cohort after fulfillment and refunds. It is not current-month accounting profit, a forecast of demand, or a statement of actual business performance. All paid orders are budgeted for eventual redemption, including orders whose personalization remains unfinished.

Pricing references were reviewed on **28 November 2026**. Region, plan, payment method, tax treatment, and provider pricing must be rechecked before release. The workbook uses USD and a US domestic-card scenario.

## Editable inputs

The workbook contains two sheets: `Inputs` and `Cost model`. `Inputs!C7` is the active order-volume input. Extra allocated overhead is entered at `Inputs!C15`.

| Driver | Baseline | Meaning |
| --- | ---: | --- |
| Package price | $9.99 | Proposed single family entitlement |
| Full refund rate | 2% | Assumption covering service failures and applicable legal/policy cancellations; no inactivity refunds |
| Acquisition cost | $3.00 per paid order | Blended scenario input, including orders later refunded |
| Generation allowance | $0.25 per paid order | Conservative average budget; not a measured provider cost |
| Other variable allowance | $0.10 per paid order | Placeholder for additional variable operating costs |
| Average children | 2.5 | Workload assumption |
| Narration length | 900 characters per child | Short companion message, separate from the full letter |
| Text generation | 6,000 input and 2,000 output tokens per order | Workload assumption |
| Retry/correction overhead | 10% | Planning allowance requiring pilot validation |

The model uses the greater of the provider estimate and the generation allowance, once per paid order. It does not charge both. The provider estimate is approximately **$0.04708 per order** under these inputs, while the modeled generation expense remains **$0.25**.

Pricing inputs are sourced from [Stripe](sources.md#12-stripe-payment-and-refund-behavior), [Nova](sources.md#15-nova-model-and-planning-price), [Polly](sources.md#17-polly-and-aws-data-use-opt-out), [Cloudflare](sources.md#1-cloudflare-workers-pricing), and [Resend](sources.md#11-resend-pricing). The Nova price is a planning reference; the final account/region quote remains a gate.

## Cohort contribution

The following scenarios allocate one active month of the proposed platform plans and the modeled storage usage. They include processing fees, refund allowance, generation, other variable costs, and advertising. Tax, labor, and unallocated professional/setup costs are excluded.

| Paid orders | Allocated platform overhead | Contribution before acquisition | Break-even CAC | Contribution after $3 CAC |
| ---: | ---: | ---: | ---: | ---: |
| 0 | $26.97 | -$26.97 | Not applicable | -$26.97 |
| 100 | $26.97 | $858.08 | $8.58 | $558.08 |
| 1,000 | $27.27 | $8,823.22 | $8.82 | $5,823.22 |
| 10,000 | $31.32 | $88,473.58 | $8.85 | $58,473.58 |

Break-even CAC is the residual contribution available for acquisition after the other modeled expenses. It is not a suggested advertising bid or a guarantee that traffic can be acquired at that cost.

For the baseline domestic-card scenario, contribution before platform overhead and acquisition is:

`9.99 × (1 − 0.02) − (9.99 × 0.029 + 0.30) − 0.25 − 0.10 = 8.85049`

Original processing fees are retained in the modeled refund scenario. A valid cancellation request is distinct from an unfinished checklist. Refund sensitivity must be increased where the actual legal/customer behavior warrants it.

## Seasonal overhead

The proposed paid plans start at $5 per month for Workers and $20 per month for transactional email. Two ordinary nonpremium domains are modeled at $23.62 per year in total. Domain availability and an actual purchase are not established by this illustration. [Hosting](sources.md#1-cloudflare-workers-pricing), [email](sources.md#11-resend-pricing), and [domain rate](sources.md#21-domain-planning-rate).

Keeping those plans active for a full year gives an approximate **$323.62 annual baseline before usage**. At only 100 annual paid orders, allocating the entire annual baseline reduces the illustrative break-even CAC to approximately **$5.61**.

Additional active months, legal/setup spending, monitoring, and other overhead belong in the allocation. Seasonal downgrades are acceptable only while login, paid-entitlement recovery, outstanding fulfillment, and required refunds remain available.

## Outstanding obligations

Checklist completion is an operating snapshot, not a reduction in the eventual cost forecast. At 1,000 orders and 90% completion, 100 paid entitlements remain outstanding. The workbook shows their gross value and an indicative generation cash reserve separately.

The cash reserve is a set-aside indicator and is not deducted a second time from cohort contribution. Paid but unfinished orders do not become free profit, expire silently, or trigger automatic refunds.

## Acquisition measurement

Pilot reporting combines aggregate campaign spending, optional adult-entered source or promo data, and operational paid/submitted/ready/refunded counts. Visitor-level attribution is outside the essential-storage baseline.

`Blended CAC = acquisition spending / paid orders`

Paid orders remain the denominator even when subsequently refunded, because the model separately deducts the refund allowance. Report the attribution window and avoid presenting incomplete visitor counts as precise conversion rates.

## Operating limits

Live admission ceilings, concurrency budgets, and financial exposure settings are private deployment configuration. Their design is public: reserve capacity before creating payable checkout sessions; bound retries and production spending; pause new sales before accepted obligations lose capacity; preserve refunds and account access during a sales pause.

A provider-generation ceiling does not cap losses from acquisition spending, card testing, disputes, compromised credentials, or platform usage. Those risks require separate limits and reporting.

## Validation record

The baseline workbook was recalculated at zero, 100, 1,000, and 10,000 paid orders. Checks covered pending entitlements, additional allocated overhead, selection of estimated generation expense versus allowance, storage rounding, and formula errors. Spreadsheet validation does not establish actual sales performance or provider quality.

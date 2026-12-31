# Launch plan: from demo to a SaaS people can register for

Status: plan of 2026-12-31. Decision 1 is made (a new, empty AWS account, which Rifat opens). The code of step 1 is built and tested;
its real-account test waits for the two AWS accounts. Nothing is bought or created.

Goal: a stranger can register, connect their own AWS account without our help, see costs and recommendations, invite colleagues and
pay. Launch covers **AWS only**; Azure and Google Cloud follow.

## 1. Steps

Every step ends with its "done when" test. Steps 1 to 3 need no paid service, except that step 1 needs AWS accounts to test with.

### Step 1: customers connect their own AWS account
- CloudOpt gets its own AWS account and one identity that customers' roles trust. It holds no resources of its own.
- An **Open AWS** button opens the customer's CloudFormation page with our template and values filled in.
- The template also creates the FOCUS cost export, so the customer has no manual step. A second version uses the bucket and Cost and
  Usage Report they already have (today's template always tries to create a new bucket).
- A **connection check** shows a tick or exactly what is missing, and starts the first scan by itself.
- An account that is already connected cannot be added twice in one organisation, because its costs would count twice.

**Done when:** a second real AWS account is connected with the button alone, scanned, and disconnected by deleting its stack.
**Needs Rifat's yes:** creating CloudOpt's AWS identity, and creating the stack in the test account.

### Step 2: registration and teams
- Public sign-up with email confirmation, password reset, and Google and Microsoft sign-in, all handled by the identity provider.
- First-time path: register, name the company, connect AWS, see results.
- Invite colleagues by email, change roles, remove people, leave a company.
- Protection against fake sign-ups: rate limits, and one free company per person until they pay.

**Done when:** a new person gets from the sign-up page to their first recommendations with no help from us.

### Step 3: ready to run online
- Container images, Bicep templates, a staging and a production environment, and deployment from GitHub with an approval step.
- Private databases, secrets in Key Vault, backups with a tested restore, monitoring and alerts to us.
- Move raw bill files from the local disk to Azure Blob storage.
- Test the job queue on Azure Managed Redis. Azure Cache for Redis, named in CLAUDE.md, retires on 30 September 2028.

**Done when:** staging can be created and removed with one command, and a restore has been tested.

### Step 4: pilot with 3 to 5 friendly companies, free of charge
- Production goes live at the real address, by invitation only.
- Finish what pilots need daily: cost explorer, weekly email, alerts, known improvements to the recommendations.
- Compare recommendations with AWS in each account, and measure how much was really saved.

**Done when:** three companies used it for four weeks, no data crossed between companies, and at least two would pay.

### Step 5: payments and company administration
- Plans, a free trial, limits per plan, invoices, cancelling, failed payments.
- Company settings, data export, and deleting a company with all its data.
- A small operator console: companies, usage, failed syncs.

**Done when:** a test company can subscribe, change plan, cancel, export and delete itself.

### Step 6: security review, then open to everyone
- OWASP ASVS level 2 review, load test, outside penetration test, and fixing what they find.
- Terms of service, privacy policy, data processing agreement, security page, status page, support address.

**Done when:** no serious finding is open, and the legal pages are published.

### After launch
Azure and Google Cloud, AI explanations and questions, Teams/Slack/Jira, SOC 2 when larger customers ask for it.

## 2. Time
- **Building:** steps 1, 2, 3 and 5 are roughly 1 to 3 hours of Claude's working time each, tests included. This is an estimate.
- **What sets the calendar:** decisions, account approvals (identity provider, payment provider), the four-week pilot, the outside
  security test and legal texts.

## 3. Monthly running costs
Azure list prices for East US on 2026-12-31, always on, 730 hours, without tax. Sizes are assumptions until the load test.

| Part | Pilot | Open launch |
|---|---|---|
| Web, API and worker (Container Apps) | $100–160, one copy each | $205–315, two copies each |
| Postgres | $16 (B1ms, 32 GB) | $290 (2 vCores with standby, 128 GB) |
| ClickHouse Cloud | $67–160 (Basic) | from about $500 (Scale) |
| Redis (Azure Managed Redis B0) | $12 | $24, with a second copy |
| Image registry | $5 | $20 |
| Logs and monitoring | $0–12 | about $35 |
| Private networking | – | about $75 |
| Email, files, keys | about $5 | about $10 |
| Staging | created only when needed | $60–100 |
| **Total** | **about $205–370** | **about $1,200–1,400** |

- Sign-in with Microsoft Entra External ID is free for the first 50,000 active users a month.
- CloudOpt's AWS identity costs nothing; the public template file costs cents.
- ClickHouse is the least certain line: the high pilot figure means it never sleeps, and the Scale figure comes from a third party.
- Customers pay AWS a small amount themselves for the metrics a scan reads (about $0.01 per 1,000) and for storing their export.

## 4. One-off and later costs
| Item | Cost | When |
|---|---|---|
| Penetration test (one web app and its API) | about $5,000–15,000 | Step 6 |
| Legal texts | ask for a quote | Before the pilot in simple form, complete in step 6 |
| Payment fees (Paddle) | 5% + $0.50 per payment, tax handling included | From step 5 |
| SOC 2 Type 2, first year | about $15,000–30,000 | Only when customers ask |

**What it takes to cover the running costs:** a $99 plan leaves $93.55 after Paddle's fee. About 4 paying companies cover the pilot
setup and about 15 cover the open-launch setup.

## 5. Decisions for Rifat
| # | Decision | Recommendation | Needed before |
|---|---|---|---|
| 1 | Which AWS account holds CloudOpt's identity? | A **new, empty account** owned by Hashterisk. Not one that runs customer systems: every customer would trust it | Step 1 |
| 2 | Which second AWS account plays the customer? | A new sandbox account | Step 1 |
| 3 | Sign-in service | **Entra External ID**: no server to run and free at our size. Keycloak stays for development | Step 2 |
| 4 | Product name and domain | Pick one. The app says CloudOpt, the repository FinOps Platform; check that the name is free to use | Step 2 |
| 5 | Hosting region | One US region first. Choose the EU instead if the first customers are European | Step 3 |
| 6 | Infrastructure tool | Confirm **Bicep** | Step 3 |
| 7 | Monthly spending limit | $400 for the pilot, with an alert at 80% | Step 3 |
| 8 | Who are the pilot companies? | 3 to 5 that already spend a noticeable amount on AWS | Step 4 |
| 9 | Company and country that sells it | See payments below | Step 5 |
| 10 | Prices | A free scan, then a flat monthly price by AWS spend. Avoid a share of savings: hard to prove, easy to dispute | Step 5 |

**Payments.** Stripe does not support businesses registered in Bangladesh. If the seller is a Bangladeshi company, use **Paddle**: it is the
seller of record, handles sales tax worldwide, and Bangladesh is not on its list of unsupported countries (it still reviews each
applicant). With a company in a Stripe country, both are possible.

## 6. Main risks
| Risk | What we do |
|---|---|
| Customers hesitate to give access | Read-only role they can inspect and delete, no stored keys, a public security page |
| One company sees another's data | Already enforced and tested in every database; tested again in the penetration test |
| A wrong recommendation causes an outage | CloudOpt never changes anything; each item shows its evidence and risk |
| CloudOpt's AWS identity is misused | Separate account, no keys, external ID per customer, alerts on unusual use |
| Costs grow before income | Spending limit, pilot sizes first, larger sizes only when load needs them |

## Sources
- Azure: Retail Prices API (prices.azure.com) · Azure Cache for Redis retirement: learn.microsoft.com/azure/azure-cache-for-redis/retirement-faq
- Entra External ID: azure.microsoft.com/pricing/details/microsoft-entra-external-id
- ClickHouse: clickhouse.com/pricing; Scale starting figure: dev.to/beton/clickhouse-pricing-teardown-2026-209h
- AWS: quick-create links (AWSCloudFormation user guide), `AWS::BCMDataExports::Export` (template reference), FOCUS 1.2 table (Data Exports guide)
- Paddle: paddle.com/pricing and its supported-countries page · Stripe and Bangladesh: worldfirst.com South Asia Stripe guide (not Stripe's own page)
- Penetration tests: getastra.com and strac.io cost guides · SOC 2: drata.com and probo.com cost guides (sellers of these services; indicative only)

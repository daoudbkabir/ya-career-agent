# Youth Academy Career Agent

Open-source bilingual career and education chat assistant for [Youth Academy](https://yaopportunities.blogspot.com/). It embeds as a floating, waving sloth launcher on Blogger and serves the chat, API, retrieval data, and minimal operations console from one Cloudflare Worker origin. Visitors do not need Google sign-in and the assistant does not redirect to Drive or Apps Script.

The public chat can help visitors understand Youth Academy's public services, discuss scholarships and admissions, find articles, plan careers, improve CV/application materials through guidance, practice interviews, and plan studies. It gives general guidance; it does not make official decisions or guarantee admissions, scholarships, jobs, visas, or service availability.

## V1 features

- Anonymous, session-based English and Bangla chat with streamed answers from configured free-tier providers.
- Accessible responsive Blogger launcher with sloth avatar, greeting, open/close/minimize/expand controls, and a separate chat iframe.
- Markdown subset with safe escaping, source links, message timestamps, copy/regenerate, helpful/unhelpful feedback, quick prompts, theme toggle, clear-confirmation, response cancellation, and retry handling.
- Provider adapters for Gemini Developer API, Groq and OpenRouter. Gemini and Groq model IDs are allowlisted; OpenRouter accepts only its free router or `:free` model IDs. Every provider also requires an explicit owner free-tier confirmation and app-side request caps. Those controls cannot inspect account billing; leave provider billing disabled.
- Optional Tavily web-search adapter, disabled by default and limited by an application monthly cap. When disabled/exhausted, the agent says live search is unavailable.
- Blogger published feed ingestion, idempotent updates, stale article deactivation after a successful full sync, relevant article/FAQ retrieval, and daily scheduled plus authenticated manual synchronization.
- Confirmed service request intake with minimum fields, charges/privacy notice, explicit separate confirmation, D1 idempotency key, AES-GCM encrypted payload, unique receipt reference, 180-day deletion, and admin-only review. Optional ntfy notification contains only reference and category.
- Protected operations console for requests/status, sync, FAQs, feedback, usage and provider configuration. Admin APIs use a server-only password, signed HttpOnly cookie, same-origin checks, CSRF token for changes, and login rate limiting.
- D1 migrations, GitHub Actions tests/deploy, privacy page, Blogger setup guide, English and Bangla operator documentation.

## Architecture

```text
Blogger page
  └─ /embed.js + /embed.css (isolated shadow-DOM launcher)
       └─ same-origin iframe / (chat UI)
            ├─ POST /api/chat ─ D1 article/FAQ retrieval + optional Tavily search
            │                   └─ Gemini → Groq → OpenRouter (only explicitly confirmed free configs)
            ├─ POST /api/requests/prepare → preview only
            ├─ POST /api/requests → consent + encryption + receipt
            └─ POST /api/feedback

/admin.html ─ signed admin session ─ /api/admin/* ─ D1 requests, FAQs, sync, usage
Cloudflare Worker + static assets + D1 + daily Cron trigger
```

The D1 schema is in [`migrations`](migrations/). API flow, data model, security boundaries, audit findings, and acceptance checklist are in [`docs/PROJECT_AUDIT_AND_ARCHITECTURE.md`](docs/PROJECT_AUDIT_AND_ARCHITECTURE.md). Public requests have only `chat_only` capability; service intake is a separate consent-gated API. Document generation/export, payments, education platform, voice/video, examinations, and general tool execution have no public endpoint.

## Free service limits checked 2026-12-16

Free tiers are shared across site visitors and may change; they are not unlimited guarantees. This repo must remain on no-billing accounts/plans:

- Cloudflare Workers Free currently documents 100,000 Worker requests/day. D1 Free currently documents up to 5 million rows read/day, 100,000 rows written/day, 5 GB account storage, and 500 MB/database. Exceeding limits may cause failures until reset. See [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/).
- OpenRouter free models currently have $0 model pricing; official docs report a shared 50 free-model requests/day and 20/minute limit. Failed requests may count. The code accepts only `openrouter/free` or IDs ending in `:free`; it never routes to paid models. See [OpenRouter free models](https://openrouter.ai/collections/free-models).
- Groq publishes rate limits per model/account. Exact limits must be read in the owner’s [Groq account](https://console.groq.com/docs/rate-limits); enable it only on a free account with billing disabled and confirm the selected model is included in that account’s free allowance.
- Gemini API free model access and request quotas vary by model/project. Check the owner’s AI Studio account and current [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing) and [rate limits](https://ai.google.dev/gemini-api/docs/rate-limits). Keep project billing disabled. The API key itself does not prove free-tier eligibility.
- Optional Tavily Researcher currently advertises 1,000 credits/month without a card; the app caps itself at 900 basic searches/month. Do not configure a paid/auto-upgrade account. See [Tavily pricing](https://www.tavily.com/pricing) and [credits docs](https://docs.tavily.com/documentation/api-credits).
- Optional ntfy.sh notifications use a free public topic. Topics are public and the topic name acts like a password; use a random secret topic. Notifications carry a request reference/category only, not contact details. See [ntfy publish docs](https://docs.ntfy.sh/publish/).

Cloudflare, Google, Groq, OpenRouter, Tavily, and ntfy hosted services are managed services, not all open-source. The application source is Apache-2.0; hosting/model/search free-tier eligibility and availability are controlled by those providers. The application’s caps prevent it from intentionally routing above configured ceilings, but account billing state is outside this code. Keep paid billing disabled with the provider.

## Deploy on Cloudflare Free

1. Fork/clone this public repository and use a Cloudflare account on the **Free** plan. Do not add a payment method or enable a paid plan.
2. Create a D1 database named `ya-career-agent-usage`; copy its database ID into `wrangler.jsonc` instead of `REPLACE_WITH_CLOUDFLARE_D1_DATABASE_ID`.
3. Add GitHub repository secret `CLOUDFLARE_D1_READ_TOKEN` with the Cloudflare `D1 Read` permission for inspection. Add repository variable `CLOUDFLARE_ACCOUNT_ID` with the 32-character account ID that owns the database. The inspection workflow checks the D1 UUID and name in that account before issuing read-only SQL queries. For deployment only, add repository secret `CLOUDFLARE_API_TOKEN` scoped to Workers Scripts edit and D1 edit.
4. Create new provider keys (keys from Apps Script cannot be read back). Only enable them after checking the provider account has no billing or paid upgrade. Current adapter model IDs are Gemini `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, or `gemini-2.5-flash-lite`; Groq `openai/gpt-oss-20b` or `openai/gpt-oss-120b`; OpenRouter `openrouter/free` or a currently available ID ending in `:free`. The code rejects unlisted Gemini/Groq models and non-free OpenRouter IDs. Model/provider availability and free eligibility can change; account confirmation remains required.

   Add only the provider secrets you intend to use:

   ```sh
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put GROQ_API_KEY
   npx wrangler secret put OPENROUTER_API_KEY
   ```

   Set the matching `*_FREE_TIER_CONFIRMED` variable to `true` only after confirming the account has billing disabled and the selected model is available on the account's free tier. The application skips a provider unless both its key and confirmation are present. This flag is an owner attestation, not an API-level billing lock.
5. Create the admin password with at least 20 characters and store it only in the Worker. The admin login fails closed if the password/session secret is weak or the Cloudflare `ADMIN_LIMITER` binding is absent. Create the signing/encryption secrets separately:

   ```sh
   npx wrangler secret put ADMIN_PASSWORD
   npx wrangler secret put SESSION_SECRET
   npx wrangler secret put REQUEST_ENCRYPTION_KEY
   ```

   Use at least 20 random characters for `ADMIN_PASSWORD`, at least 32 characters for `SESSION_SECRET`, and exactly 32 random bytes encoded as base64 for `REQUEST_ENCRYPTION_KEY`. Keep a secure backup; losing the encryption key makes stored request payloads unreadable. Never paste these values into chat, Git, or screenshots.
6. Optional: create a free Tavily Researcher key and set `TAVILY_API_KEY`; only set `TAVILY_FREE_TIER_CONFIRMED=true` after confirming the free plan has no payment method/auto-upgrade. The code caps use to 900 basic searches per month. Optional `NTFY_TOPIC` should be a long, random, unguessable topic; notifications are publicly readable by anyone who knows the topic.
7. Run **Actions → Inspect D1 migration state → Run workflow**. It verifies the code, then uses Wrangler's JSON D1 query mode for read-only `sqlite_master` and `d1_migrations` SELECTs. Review the target UUID, repository migration files, remote applied/pending names, eligibility, and SHA-256 fingerprint in the job summary. Do not proceed if the state is blocked or unexpected. (Wrangler v4's `d1 migrations list` invokes `CREATE TABLE IF NOT EXISTS d1_migrations` before listing, so it is not used in this read-only workflow; see the [Wrangler implementation](https://github.com/cloudflare/workers-sdk/blob/main/packages/wrangler/src/d1/migrations/list.ts).)
8. If the report is eligible, run **Actions → Deploy Youth Academy Career Agent → Run workflow** manually. Supply the exact database UUID and fingerprint from the inspection summary, then enter `APPROVE_D1_AND_WORKER_DEPLOY`. The deployment workflow runs verification again, re-reads the remote ledger, recomputes the fingerprint for the exact current Git revision, and refuses missing, stale, malformed, inconsistent, or mismatched approval before its first mutation. It then applies migrations and deploys in order. Inspection success alone does not apply migrations or deploy anything.
9. If inspection reports an unknown/inconsistent state or fails to parse the read-only query result, stop and investigate manually. Do not run `migrations apply` to reconcile it. The fingerprint changes if the database UUID, remote applied state, repository revision, migration inventory, or migration contents change.
10. Open `https://ya-career-agent.<your-subdomain>.workers.dev/healthz` and verify `{ "ok": true }`. Check `/`, `/blogger-install.html`, and `/admin.html`. Sign in to admin at `/admin.html`, run a manual Blogger feed sync, and confirm provider statuses before installation.
11. Use [`public/blogger-install.html`](public/blogger-install.html) for the exact snippet. In Blogger: **Layout → Add a Gadget → HTML/JavaScript**, paste the snippet with your Worker URL, save, and test the public Blogger site in a private/signed-out session. It adds only the sloth assistant and preserves the opportunity banner.

### Secrets and variables

| Name | Type | Required | Purpose |
| --- | --- | --- | --- |
| `CLOUDFLARE_D1_READ_TOKEN` | GitHub secret | inspection and pre-deploy reinspection | Cloudflare D1 Read permission only. The workflow maps it to Wrangler's standard token variable only for read-only SQL queries. |
| `CLOUDFLARE_API_TOKEN` | GitHub secret | deploy | D1 edit and Worker Scripts edit, used only after fingerprint approval. |
| `CLOUDFLARE_ACCOUNT_ID` | GitHub variable | inspection and deploy | Cloudflare account that owns the Worker and D1. |
| `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` | Worker secrets | at least one | Provider keys; use free-only accounts and keep billing disabled. |
| `*_FREE_TIER_CONFIRMED` | Worker variable | for each enabled provider | Explicit owner confirmation of account-side free eligibility. Defaults false. |
| `ADMIN_PASSWORD` | Worker secret | yes | Admin login password. |
| `SESSION_SECRET` | Worker secret | yes | HMAC signing secret for admin sessions (32+ characters). |
| `REQUEST_ENCRYPTION_KEY` | Worker secret | yes | Base64-encoded 32-byte AES-GCM key for service-request payloads. |
| `TAVILY_API_KEY` | Worker secret | optional | Optional free search provider key. |
| `TAVILY_FREE_TIER_CONFIRMED` | Worker variable | optional | Owner confirms free account/no paid billing. Defaults false. |
| `NTFY_TOPIC` | Worker secret | optional | Random private-ish topic name; ntfy topics are public. |
| `CHAT_DAILY_LIMIT` and `*_DAILY_CAP` | Worker variables | optional | Conservative application protection caps. They are not upstream quota claims. |
| `ALLOWED_EMBED_ORIGINS` | Worker variable | yes | Exact HTTPS Blogger origin(s) allowed to frame the app. |

Cloudflare bindings (`CHAT_DB`, `VISITOR_LIMITER`, `REQUEST_LIMITER`, `ADMIN_LIMITER`) are declared in `wrangler.jsonc`. Do not set any paid-model route or automatic provider upgrade.

## Local development

Requires Node.js 22 or later. Wrangler is invoked with `npx` and does not add a runtime dependency.

```sh
npm run verify
npx wrangler d1 create ya-career-agent-usage
# Put the returned database ID in wrangler.jsonc.
npx wrangler d1 migrations apply ya-career-agent-usage --local
npx wrangler dev
```

Put local-only keys in `.dev.vars` (ignored by Git). For admin and request intake, configure `ADMIN_PASSWORD`, `SESSION_SECRET`, and `REQUEST_ENCRYPTION_KEY`. For model calls, configure a key and matching free-tier-confirmation variable. Never commit `.dev.vars`.

## Admin operations

- Open `/admin.html` at the Worker origin; the same-origin console is separate from the public chat.
- Requests are created only after the visitor sees their summary, charge notice, privacy notice, and checks explicit confirmation. Admin may update status or securely delete payload data.
- `/api/admin/knowledge/sync` is available through the authenticated console. A Cloudflare Cron Trigger also syncs daily at 03:00 UTC (09:00 Asia/Dhaka); sync is repeatable.
- FAQ entries are managed in the console and become retrievable context. Provider order/caps are D1 settings; secrets and account-level free-tier confirmation remain Worker settings.
- Service request payloads are encrypted at rest by the application. Retain the key securely. The daily retention task blanks encrypted payloads after 180 days and removes feedback after one year. D1 backups/Time Travel remain subject to Cloudflare Free limits; export the database regularly if you need an independent backup.

## Verification and limits

Run `npm run verify` before release. CI checks module syntax, API/security contracts, provider model allowlists and confirmation gates, encryption/session behavior, migration/query schema assumptions, and widget source/message behavior. Automated widget checks use a VM; they are not a real browser test. A successful local suite cannot prove that live keys work, that provider or Cloudflare accounts remain free, that the target D1 is correct, or that Blogger was updated. This repository does not claim deployment until the Worker URL and anonymous live chat have been checked.

The project does not store chat transcripts server-side, does not store visitor IP addresses in D1, and does not expose admin APIs to the public widget. For questions or service requests use [Youth Academy Contact](https://yaopportunities.blogspot.com/p/contact-us.html).

# Youth Academy Career Agent

Open-source source code for the Youth Academy visitor consultant. The Worker serves the chat interface and API from one origin, so it does not send visitors through a Google Apps Script URL or depend on their Google account/profile.

## What it does

- Career and education consultant in English and Bangla: opportunity discovery, scholarships/admissions, CV and letter drafting, interviews, tutoring, and study planning.
- Live discovery search for opportunity questions, with official-source verification instructions.
- Free-provider failover: Gemini Developer API, Groq, then OpenRouter's `openrouter/free` router. No paid-model route is configured. Provider availability, free tiers, and model quality can change; visitors share the configured free quotas.
- Daily aggregate call caps in Cloudflare D1 and a per-visitor rate limit binding. D1 stores counters only, not visitor messages, IP addresses, or chat history.
- The existing sloth chat UI, served directly by the Worker.

## Architecture

```text
Blogger iframe → Cloudflare Worker (static chat + /api/chat) → free model providers
                                      ├→ DuckDuckGo HTML search
                                      └→ Blogger public RSS feed
                       D1 counters + Cloudflare rate-limit binding
```

The repository is Apache-2.0 licensed. Cloudflare and AI providers are hosted services, so the software is open source while the deployed service is not self-hosted. Free provider tiers are quota-limited and are not a promise of unlimited availability.

## Deploy from GitHub (free-tier setup)

1. Create a **public** GitHub repository and upload this project, keeping the root files and folders intact.
2. Create a Cloudflare account on its Free plan. Do not enable Workers Paid or add billing for this setup.
3. Create a D1 database named `ya-career-agent-usage`. Copy its database ID into `wrangler.jsonc`, replacing `REPLACE_WITH_CLOUDFLARE_D1_DATABASE_ID`.
4. Create a Cloudflare API token with Workers Scripts edit and D1 edit for this account. In GitHub repository settings, add:
   - Repository secret `CLOUDFLARE_API_TOKEN`.
   - Repository variable `CLOUDFLARE_ACCOUNT_ID`.
5. Add provider keys as **Worker secrets**, never as repository files or GitHub variables:

   ```sh
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put GROQ_API_KEY
   npx wrangler secret put OPENROUTER_API_KEY
   ```

   Use free-tier keys only. Keep Gemini's project unbilled and do not add credits/billing to Groq or OpenRouter. One provider key can run the chat; adding more enables fallback. Secret values cannot be copied from the old Apps Script project, so create new keys and revoke any key previously exposed in screenshots.
6. Set the database ID before the first deploy. Ensure the Cloudflare account variable is set to the ID of the account that owns the D1 database. Push to `main` or run the GitHub Actions workflow manually. It applies the D1 migration, then publishes the Worker and static chat page. The resulting public URL is `https://ya-career-agent.<your-account-subdomain>.workers.dev`.
7. Open the Worker URL and check `/healthz`. Then use a fresh private browser session to submit a question; check that the answer appears before changing Blogger.
8. In Blogger's logged-in owner account, edit the existing chat iframe source to the Worker URL. Keep the existing sloth launcher, banner, and surrounding widget markup. Example:

   ```html
   <iframe src="https://ya-career-agent.YOUR-SUBDOMAIN.workers.dev/" title="Youth Academy career and study guide"></iframe>
   ```

   The Worker allows the configured Blogger origin to frame it. If Blogger later uses another public origin, add only that public site origin to `ALLOWED_EMBED_ORIGINS` in `wrangler.jsonc` and redeploy.

## Free usage and privacy

- Default overall cap: 135 incoming messages per Dhaka day. Provider attempt caps are separately conservative and configurable in `wrangler.jsonc`; adjust them only to match the current free limits on your actual accounts.
- Free API quotas are shared by every visitor. A provider may rate-limit, change models, or stop offering a free tier. Failover can improve availability but cannot guarantee a response or eliminate all limits.
- `openrouter/free` chooses among currently available free models and can vary in response quality. No paid fallback exists in this code.
- D1 stores daily request counters only. Conversation history remains in the visitor's current page memory. The Worker sends prompts to the chosen provider and opportunity queries to DuckDuckGo; do not send passwords, identity numbers, payment data, or private documents.
- Cloudflare's per-visitor binding is best-effort and may be approximate across edge locations. The D1 daily cap is the shared provider-spend safeguard; all configured models must remain on accounts with billing disabled to guarantee no paid use.

## Local development

Requires Node.js 22 and Wrangler 4:

```sh
npm install --global wrangler
npx wrangler d1 create ya-career-agent-usage
# Add the returned ID to wrangler.jsonc.
npx wrangler d1 migrations apply ya-career-agent-usage --local
npx wrangler dev
```

Put local-only secrets in `.dev.vars` (already ignored by Git); never commit it. The production Worker requires `CHAT_DB`, configured provider secrets, and the rate limiter binding.

## Configuration

| Variable/secret | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Optional Gemini free-tier API key |
| `GROQ_API_KEY` | Optional Groq free-tier API key |
| `OPENROUTER_API_KEY` | Optional OpenRouter key for `openrouter/free` |
| `GEMINI_MODEL`, `GROQ_MODEL`, `OPENROUTER_MODEL` | Optional model overrides; avoid paid models |
| `CHAT_DAILY_LIMIT` | Overall incoming-message cap (default 135) |
| `SITE_CONTEXT` | Approved business facts only |
| `ALLOWED_EMBED_ORIGINS` | Comma-separated trusted public HTTPS origins allowed to frame the UI |

For current free-tier models/quotas, confirm provider documentation before increasing limits. See [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing), [Groq rate limits](https://console.groq.com/docs/rate-limits), and [OpenRouter free models](https://openrouter.ai/collections/free-models/).

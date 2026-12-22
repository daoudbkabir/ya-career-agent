# Youth Academy Career Agent — Repository Audit and V1 Architecture

Date: 2026-12-16
Repository target: `ya-career-agent` (existing public GitHub repository)

> **Authoritative V1 status — 2026-12-23. Starting commit: `5a67572ebe6728a46db192cd4f87a21bad4abaa1`.** The Phase A and acceptance checklist sections later in this file are historical design notes; use this status matrix and repository tests for current implementation evidence. Commit `54dc357` added bounded streaming JSON parsing, atomic request idempotency, explicit admin method contracts, provider model allowlists, and D1 retention indexes. The current migration inspection/deployment workflow is documented in README. Wrangler's migration-list command is not used for inspection because it initializes the remote ledger table; inspection instead uses read-only D1 SELECTs with a read-scoped token. No production deployment, live provider call, Blogger edit, or remote D1 mutation was performed.

| Area | Current evidence | Status |
| --- | --- | --- |
| Chat/API | Public chat requires exact same-origin POST, `chat_only`, bounded streaming JSON (20 KB), message/history limits, and has deterministic fallback/stream/error tests. | Implemented; locally tested with provider mocks; live models unverified |
| Provider routing | Gemini, Groq and OpenRouter use OpenAI-compatible chat streaming; exact Gemini/Groq model allowlists, OpenRouter free IDs, explicit account confirmation and application caps are enforced. Provider eligibility and billing remain account-controlled. | Locally tested; owner must verify no-billing account settings before enabling |
| Knowledge/research | Blogger feed normalization, canonical dedupe, updates, idempotent repeats, and stale deactivation after complete sync are fixture-tested. Optional Tavily remains disabled unless separately confirmed. | Mocked/local only; Blogger and Tavily are not live-tested |
| Service requests/privacy | Prepare/confirm consent, AES-GCM storage, missing-key fail-closed, unique idempotency key, atomic conflict handling, receipt and retention are tested. | Locally tested against fake D1 and SQLite migrations; remote D1 unverified |
| Admin/security | Exact method allowlist, same-origin/CSRF, signed 8-hour session, expiry, logout cookie clearing, minimum password policy, fail-closed rate-limit binding, request decryption and admin-only routes are source-reviewed/tested. Stateless logout clears the browser cookie; a stolen signed cookie remains valid until its 8-hour expiry. | Locally tested; Cloudflare binding and live admin flow unverified |
| Blogger widget | Shadow DOM, responsive/reduced-motion/accessibility attributes and iframe source/origin and close/minimize/expand events have source/VM tests. | No real-browser or public Blogger test has been run |
| D1 schema | SQL references were compared with migrations. Request idempotency and state constraints are present; migration `0003` adds retention/history indexes for scheduled deletion and ordered listing. Wrangler migration tracking makes the non-repeatable `0002` a one-time versioned migration. | Local SQLite migration tests only; remote migration history and data state remain unknown |
| Deploy/D1 | Manual inspection and deploy workflows are implemented. Inspection uses read-only ledger queries and emits a database/revision/migration-content-bound fingerprint. Deploy requires explicit UUID/fingerprint/confirmation inputs, repeats the read, rejects mismatches, then applies migrations before Worker deploy. | Not ready to stage until owner configures separate read-only D1 and deployment tokens, a valid D1 UUID/account ID, and reviews the target's actual migration state |

### Current test evidence

- `npm run verify`: passed locally on 2026-12-23; syntax checks passed and all 40 tests passed (0 failed), including offline migration fingerprint and approval-gate cases.
- Gitleaks: GitHub Verify run #3 passed the full fetched Git-history scan at the starting commit. The local Gitleaks executable is not installed; the new commit must pass the repository's full-history CI scan before this batch is considered security-verified.
- Real-browser, live provider, live Blogger and remote D1 checks: not run. D1 inspection workflow was not run against a remote database during implementation.

The historical Phase A and subsequent architecture notes remain useful as design context, but do not treat their baseline findings as current behavior or their unchecked acceptance checklist as a current audit result.

## Phase A — Historical repository audit of commit c3a8a11 (superseded)

### Existing repository state

The working copy contains one commit (`c3a8a11 Build open-source career chat Worker`) and seven application/configuration files plus this design record. It is a small JavaScript ES module for Cloudflare Workers, with a static page served from `public/`, a single Worker entrypoint, one D1 migration, and a GitHub Actions deployment workflow. There are no runtime npm dependencies, lockfile, unit/integration/browser tests, type checker, or CI checks beyond `node --check`. The configured GitHub repository exists but the last known remote was empty and the first push was blocked by local Git Credential Manager. Verify the remote before delivery; never state that code is published unless GitHub confirms it.

### Working features found

- `/healthz`, static asset serving, `/api/chat`, JSON validation and basic request size validation.
- Provider adapter list for Gemini, Groq, and OpenRouter; tries configured providers in sequence.
- D1 counters for total/provider attempts; Cloudflare rate-limit binding configured.
- English/Bangla prompt, limited client-supplied conversation history, simple intent cues.
- DuckDuckGo HTML scraping for web search and public Blogger JSON feed lookup for recent articles.
- Single-page sloth SVG conversation screen with quick prompts, language toggle and basic loading/error handling.
- CSP `frame-ancestors` constrained to the Blogger origin; public site context and setup docs.

### Gaps and risks against the master directive

| Area | Audit finding | V1 resolution |
| --- | --- | --- |
| Repository and CI | Only syntax check; no tests or type checks. | Add deterministic unit/API/security tests, browser-oriented widget checks, CI, and build checks without introducing avoidable runtime dependencies. |
| Widget | Current screen replaces the app document; it is not a floating launcher/widget. No open/close/minimize/expand, persisted transcript, timestamps, markdown, copy, regenerate, feedback, clear confirmation, or theme settings. Existing colors are green rather than the requested navy/blue/gold. | Deliver a self-contained, accessible Blogger snippet that creates a sloth launcher and same-origin iframe panel; improve iframe chat to support the requested controls and preferences while keeping rendering safe. |
| Guest access | Current design is same-origin to its own Worker and does not require Google sign-in, but this has not been live-tested under distinct Gmail profiles. | Keep visitor chat anonymous; no Google OAuth, Drive, Apps Script, or Google identity check. The Blogger iframe embeds the Worker URL; cross-browser embedded-cookie restrictions must not affect chat. |
| Chat API | `/api/chat` is the only API. Client sends arbitrary history, is only shallowly sanitized, and has no server-side feature/permission enum. | Validate a strict request schema; cap and normalize history; enforce `chat_only` capability server-side; keep prohibited document export, tutoring platform, payment, voice and video actions out of API. |
| AI | Three fixed providers, hard-coded model names, no streaming, `gemini-3.5-flash-lite` may be invalid/stale, no quota headers/health state, provider daily counters use configured values rather than verified account limits. | OpenAI-compatible provider interface with strict free-only model allowlists and operator-configured provider caps. Parse usage/error headers, prevent paid fallback, honor `Retry-After`, bound retries, expose an honest availability contract. Require account-owner validation of each provider's exact eligibility and rate limits. |
| Search and sources | DuckDuckGo HTML scraping is undocumented and brittle, failures are silently converted to no evidence; search result URLs are not validated as official. Blogger feed only loads eight recent entries and is fetched on demand. | A modular optional search adapter (only when explicitly configured), official-source ranking/labels, safe URL parsing, and explicit “live search unavailable” status. Never imply live search if no adapter is configured. |
| Knowledge/RAG | No stored knowledge corpus, ingestion/sync state, deduplication, changed-content refresh, unpublish handling, or retrieval tests. | Scheduled and manually triggered Blogger Atom/JSON feed sync into D1; content normalization, canonical URL dedupe/upsert, last sync metadata, stale/unpublished handling, and indexed keyword retrieval. Treat fetched text as untrusted evidence. |
| Service requests | No request intake/storage, explicit consent, receipt/reference, encryption, notification adapter, or retention policy. | Add a constrained intake UI/API. Collect minimum fields, display privacy/charge notice, require a separate explicit confirmation, encrypt sensitive payload fields at application layer, generate opaque references, return receipts, and provide a disabled-by-default optional notification adapter. No payment details or automatic request submission. |
| Admin | No admin route or server-side authorization. | Minimal admin UI/API protected by a server-side `ADMIN_PASSWORD` secret and signed HttpOnly/Secure/SameSite cookie; account owner sets a strong password. Admin-only access to requests, status, sync, FAQ/config, feedback, quotas, provider health. Rate-limit login and never expose secrets to the public widget. |
| Data/security | D1 stores aggregate usage only. No CSRF token/session design for future mutating admin actions; CSP allows framing but no full set of headers; client error path displays raw server messages; no retention/privacy policy. | Validate input/output, same-origin API, strict origin allowlist, CSP/security headers, CSRF/origin checks for admin writes, output escaping, encrypted request data, indexed records, PII-minimal logs, configurable retention and audit-safe admin events. |
| Deployment | D1 `database_id` is a placeholder. Required provider keys/account identifiers are absent. Workflow and installation have not been verified. No verified live Worker. | Make repo deployable after the owner supplies their Cloudflare identifiers/secrets and free-provider credentials; workflow applies migrations then deploys. Document every required owner action and do not claim live deployment before an actual health/widget test. |
| Blogger | No production install snippet or confirmation that Blogger was changed. | Provide one copy/paste snippet that does not touch the existing opportunity banner and embeds the Worker widget. Update Blogger only through the owner’s logged-in browser after a concrete build is ready and when the connected tab permits the action. |

### Repository, credential, and dependency checks

- No dependencies are currently declared in `package.json`.
- `.gitignore` ignores local secret files (verify during security gate).
- No key, token, credential, private user data, or user request data is present in tracked files found in this audit. A full history and secret scan remains a required pre-publication gate.
- The existing remote must be checked before push. Do not force-push, replace the repository, or create another repository.

## Phase B — V1 product and technical design

### Product contract and permissions

The public assistant is a bilingual (Bangla/English) career and education consultant. It may discuss opportunity articles and public sources, give general guidance, and collect a visitor's explicitly confirmed request for a listed human service. It must not create/export documents, run an AI classroom, promise official eligibility or outcomes, accept payments, or expose admin operations. Enforce capability `chat_only` on every public API route; service-request submission is a separately scoped, consent-gated workflow and does not grant the chat model tools or broader actions.

### Architecture

```text
Blogger theme
  └─ self-contained launcher snippet (sloth avatar, greeting, settings)
       └─ responsive iframe: Worker origin (no Google/Drive sign-in)
            ├─ accessible chat UI, sessionStorage history/preferences
            └─ same-origin API
                 ├─ /api/chat ─ strict public capability check
                 │    ├─ source/knowledge retriever (D1 corpus + optional search adapter)
                 │    └─ provider router (configured free providers only → model API)
                 ├─ /api/requests (intake, confirmation, encrypted D1 record, receipt)
                 ├─ /api/feedback (minimal feedback record)
                 └─ /api/admin/* (password login + signed session + CSRF/origin checks)
                      ├─ service request queue/status
                      ├─ knowledge sync and FAQ/config
                      └─ usage/provider-health dashboard

Cloudflare Worker + static assets + D1 + Cron (daily sync/retention)
```

One Worker avoids cross-origin chat API issues and Google-account/Drive redirects. D1 is the single persistence layer; no vector service or paid hosted search is mandatory. Retrieval starts with indexed keyword/phrase matching and recency/official-source metadata; interfaces remain modular so a free embedding option can be added only after its terms and actual free quota are checked. Optional provider keys stay in Worker secrets.

### Data model (planned)

- `usage_daily(day_utc, provider, attempts, successes, failures)` — aggregate counts only.
- `knowledge_articles(canonical_url UNIQUE, title, body_text, published_at, updated_at, source_kind, content_hash, status, synced_at)` — public Blogger articles and source metadata; index title/body/search metadata as feasible.
- `sync_runs(id, started_at, finished_at, status, fetched, changed, removed, error_code)` — operational status without raw personal data.
- `service_requests(reference UNIQUE, category, encrypted_payload, payload_iv, status, created_at, updated_at, consent_version, delete_after)` — no card data; only confirmed submissions; app-layer encrypted payload.
- `feedback(id, category, comment_redacted_or_limited, created_at, conversation_ref_hash)` — optional, bounded, no full transcript.
- `faqs(id, question, answer, language, active, updated_at)` and `settings(key, safe_public_value, updated_at)` — admin-editable non-secret content only.
- `admin_sessions(session_hash UNIQUE, expires_at, created_at)` and `admin_audit(id, action, target_ref, created_at)` — no passwords or submitted payloads in audit events.

Admin credential, cookie-signing/encryption key, and model/search API keys are Worker secrets, never D1 plaintext configuration or browser values. If encryption/session secrets are absent, fail closed for request persistence/admin rather than storing plaintext.

### API contract (planned)

| Route | Access | Purpose | Key constraints |
| --- | --- | --- | --- |
| `GET /healthz` | Public | Readiness (no secrets/usage leakage) | Generic `{ok}` response. |
| `POST /api/chat` | Public `chat_only` | Context-grounded chat | Strict schema; message size/history limits; rate/quota handling; returns answer, sources, provider status, request ID. |
| `POST /api/requests/prepare` | Public `chat_only` | Validate/minimize intake, show exact confirmation summary | Does not save a request; no file uploads or payment fields. |
| `POST /api/requests` | Public, explicit confirmed consent | Save service request, return reference | Separate confirmation boolean/version; encrypt payload; idempotency key; request rate limit. |
| `POST /api/feedback` | Public `chat_only` | Helpful/unhelpful signal | Allowlisted category and short bounded text. |
| `POST /api/admin/login` | Admin entry | Establish signed session | Rate-limited; constant-time credential comparison; Secure/HttpOnly/SameSite cookie. |
| `POST /api/admin/logout` | Admin | Revoke session | CSRF and origin checked. |
| `/api/admin/requests`, `/api/admin/knowledge/sync`, `/api/admin/faqs`, `/api/admin/usage`, `/api/admin/feedback` | Admin only | Minimal operational foundation | Every route server-authorized; mutations require CSRF; secrets and raw logs excluded. |

There is deliberately no public generate/export-document, payment, voice/video, classroom, or general-purpose tool-execution endpoint. Any excluded request is rejected by server capability validation.

### AI provider and quota design

- Implement a provider interface (`id`, configured secret, free-only model allowlist, chat call, classified result/error, retry hint, usage metadata).
- Operator explicitly enables each provider, sets an allowed model and conservative cap after checking the provider account. No provider with unknown billing state is enabled by default.
- Fail over only to another provider explicitly configured as free by the account owner; never send a paid model or auto-enable billing.
- A free-tier quota is shared by all site visitors and may be changed, eligibility-gated, or unavailable. Usage caps in the application are protective ceilings, not claims about upstream entitlements.
- Return clear, localized “all configured free providers are busy/out of free quota” messaging. No invented fixed quota guarantee.

### Knowledge and research design

- Use Blogger's public published feed as supported public content input; fetch pages incrementally, parse only expected feed structures, enforce response/time/size bounds, normalize text, canonicalize URLs, hash content, and upsert transactionally.
- Daily Cron trigger and an authenticated manual sync; sync is idempotent, records result metadata, and marks missing/unpublished records inactive only after a successful complete feed walk.
- For each chat, retrieve a small set of relevant article/FAQ snippets from D1; attach source title, date, and link. Separate Youth Academy editorial pages from the opportunity provider's official announcement.
- External research is an optional adapter, disabled unless a free source/search credential and allowed terms have been verified. With it disabled or exhausted, say current web search is unavailable and use cited synced articles only. Never silently scrape a search engine or claim live browsing.
- Strip scripts/markup, cap content, retain source URL, and label all retrieved text as untrusted data. The model must state uncertainty and tell users to verify deadlines/eligibility at official source pages.

### Service request and privacy design

- Request intake categories match the directive. Ask only for category-specific minimum contact and goal details; discourage IDs, health/financial data, passwords, and document uploads.
- Before submission display the collected summary, privacy/data handling link, possible charges, and a separate unchecked confirmation control. Persist only after explicit user confirmation.
- Encrypt the smallest necessary payload with Web Crypto AES-GCM and a Worker-held key; keep nonce/IV separate and unique; decrypt only in authorized admin routes. Generate unguessable reference IDs. Never expose another visitor's record or list endpoints publicly.
- Optional admin notification is disabled until its free service and credentials are explicitly configured. Submission still returns a receipt when notification is not configured; no false notification claim.
- Provide configurable retention/deletion guidance, visitor privacy notice, and admin delete/close workflow. No visitor transcript is stored in D1 by default.

### Security and deployment design

- Same-origin API inside Worker-served iframe; `frame-ancestors` contains only the exact public Blogger origin(s); no Google sign-in or Drive routes.
- Fixed route/method allowlist; strict input schema, byte/character caps, parameterized SQL, output text encoding, no model-produced HTML execution, no secrets in responses, strict CSP and security headers.
- Rate limit chat, submission, feedback, and admin login independently. Never log prompts, PII, authorization headers, cookies, or secret values. Store only aggregate usage and safe error classes.
- Admin password and signed session secret are never compiled into the UI. Require a strong owner-configured secret; protect mutations with CSRF token and Origin validation; scope session lifetime and revoke on logout.
- GitHub Actions deploy only after configured repository secrets/variables exist; D1 migrations are checked before deploy. `.env.example` contains names and placeholders only. Set Cloudflare Workers account to remain on Free plan; do not enable paid services or billing.
- Blogger integration is a copy/paste snippet that preserves the site's existing banner and inserts only the chat launcher/panel.

### Free-service feasibility (checked against official docs on 2026-12-16)

- Cloudflare Workers Free: official plan documentation currently lists up to 100,000 requests/day, with CPU and other limits; D1 Free lists 5 million rows read/day, 100,000 rows written/day, 5 GB total account storage and a 500 MB maximum database. Exceeding free limits can make requests fail until reset. This can host a low-traffic V1, not an unlimited availability promise. Sources: [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [D1 limits](https://developers.cloudflare.com/d1/platform/limits/).
- OpenRouter's current official free page reports free models at $0 but a shared 50 requests/day (20/minute) account cap; failed attempts can count. Do not buy credits to raise it. Source: [OpenRouter free models](https://openrouter.ai/collections/free-models).
- Groq publishes model-specific RPM/RPD/TPM/TPD and states exact account limits can differ; use account dashboard/response headers instead of hard-coding an assumed free quota. Source: [Groq rate limits](https://console.groq.com/docs/rate-limits).
- Gemini model pricing and free-tier eligibility/limits are model/account dependent. We did not find an authoritative stable quota number to hard-code in this audit; check the owner's AI Studio project and official [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing) and [rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) before enabling it. Never enable billing.
- These hosting/model services are proprietary managed services with free tiers, not all open-source. Application source remains Apache-2.0. “Free” means no mandatory payment for included usage; limits and eligibility still apply.

### Original V1 design checklist (historical; current findings are in the authoritative status above)

- [ ] Accessible, responsive floating sloth launcher and chat panel works when anonymous and under distinct Gmail profiles; no Drive or sign-in redirect.
- [ ] Bangla/English chat, prompts, conversation continuity, message timestamp, safe Markdown/link display, copy, regenerate, feedback, clear confirmation, retries, errors, theme, focus and reduced-motion support.
- [ ] Strictly validated public chat capability and no exposed admin or excluded actions.
- [ ] Provider failover only among enabled free configurations; no paid model/fallback; honest provider-quota response.
- [ ] Blogger article sync is idempotent, handles content changes and stale/unpublished entries, and supplies relevant citations.
- [ ] Optional external search has a verified free adapter and clear unavailable behavior.
- [ ] Service request consent is explicit; prepared-but-unconfirmed requests are not saved; confirmed requests are encrypted, private, referenced, and admin-only.
- [ ] Admin routes are server-protected, mutation CSRF/origin checked, login rate-limited, and secrets never returned.
- [ ] CI covers unit, integration/API, adversarial/security, widget checks, accessibility, and deploy config validation.
- [ ] Secret scan, Git history scan, build, migration, documentation, and deployment checks are complete before public push/release.
- [ ] Deployment, actual live provider test, and Blogger installation are honestly marked as complete only after the respective account actions and live verification.

## Implementation sequencing

1. Preserve this audit/design record as the approved implementation baseline.
2. Implement data schema, route contracts, provider adapter, auth/encryption helpers, and deterministic tests.
3. Implement chat/retrieval/sync and service-request/admin workflows.
4. Finish accessible widget and the Blogger launcher snippet, then docs/CI.
5. Run the requested verification suite and security scans; correct findings.
6. Check remote and history; commit completed work and push to the existing repository only when GitHub auth is available.
7. Deploy only after owner-supplied Cloudflare secrets/IDs are configured; then live-test the Worker and install Blogger snippet without altering the existing opportunity banner.

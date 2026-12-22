# Youth Academy Career Agent — বাংলা নির্দেশিকা

[Youth Academy](https://yaopportunities.blogspot.com)-এর জন্য ইংরেজি ও বাংলায় কাজ করা ওপেন-সোর্স career ও education chat assistant। Blogger সাইটে floating sloth launcher দেখায়। Chat ও API একই Cloudflare Worker origin থেকে চলে; visitor-কে Gmail দিয়ে sign in করতে হয় না এবং Google Drive/Apps Script-এ পাঠায় না।

## V1-এর সুবিধা

- Anonymous বাংলা/ইংরেজি chat; উত্তর আসার সময় text stream হয়।
- Desktop, tablet ও mobile-এর জন্য responsive floating sloth launcher, greeting bubble, open/close/minimize/expand এবং আলাদা chat panel।
- নিরাপদ Markdown, source link, message time, copy, regenerate, helpful/not helpful, quick prompts, light/dark theme, conversation clear confirmation এবং retry।
- Gemini, Groq ও OpenRouter-এর free configuration-এর মধ্যে failover। Provider চালু হবে কেবল API key এবং `*_FREE_TIER_CONFIRMED=true` থাকলে। কোনো paid model/fallback নেই।
- Optional Tavily search default-এ বন্ধ; configure করলে app মাসে সর্বোচ্চ 900 basic search করে। Search বন্ধ/quota শেষ হলে assistant live search না থাকার কথা স্পষ্ট করে।
- Blogger feed sync করে D1-এ article store/retrieve, duplicate এড়ানো, পরিবর্তিত post update, সফল full sync-এর পর missing/unpublished post inactive করা। প্রতিদিন sync এবং admin থেকে manual sync।
- Service request-এর ক্ষেত্রে charge/privacy notice, review screen এবং আলাদা explicit checkbox; তারপর AES-GCM encrypted D1 record, unique reference, duplicate request protection, admin-only access, 180 দিন পর deletion।
- Password-protected admin: request/status, article sync, FAQ, feedback, usage এবং provider order/limit।

## Free plan-এর সীমা

Free plan মানে সীমাহীন নয়। Limit visitor-রা ভাগ করে নেয় এবং service provider পরিবর্তন করতে পারে।

- Cloudflare Workers Free docs বর্তমানে 100,000 request/day বলে; D1 Free-তে দিনে 5M row read, 100,000 row write, account-জুড়ে 5 GB storage, database-প্রতি সর্বোচ্চ 500 MB। বেশি হলে request বন্ধ/ব্যর্থ হতে পারে। [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [D1](https://developers.cloudflare.com/d1/platform/pricing/)
- OpenRouter free model এখন 50 request/day এবং 20/minute shared cap; ব্যর্থ request-ও quota খরচ করতে পারে। শুধু `openrouter/free` বা `:free` model ID চলে। [Free models](https://openrouter.ai/collections/free-models)
- Groq account ও model অনুযায়ী exact limit আলাদা; নিজের account dashboard-এ যাচাই করুন। Billing বন্ধ রেখে free account-এ নিশ্চিত না হয়ে provider চালু করবেন না। [Groq rate limits](https://console.groq.com/docs/rate-limits)
- Gemini free model ও limit project/account অনুযায়ী। AI Studio-তে যাচাই করুন এবং billing বন্ধ রাখুন। [Pricing](https://ai.google.dev/gemini-api/docs/pricing), [Limits](https://ai.google.dev/gemini-api/docs/rate-limits)
- Tavily free Researcher বর্তমানে মাসে 1,000 credits, card ছাড়া; app cap 900 search/month। Paid account বা auto-upgrade ব্যবহার করবেন না। [Tavily pricing](https://www.tavily.com/pricing)
- Optional ntfy notification topic public; topic-টি random/long রাখুন। Message-এ শুধু request reference ও service category যায়। [ntfy](https://docs.ntfy.sh/publish/)

Cloudflare, Gemini, Groq, OpenRouter, Tavily ও ntfy managed service; সবগুলো open-source নয়। App-এর code Apache-2.0। Free status account-এ নিশ্চিত করতে হবে; app limit দিলেও provider account billing বন্ধ করার কাজ app-এর হাতে নেই।

## Cloudflare Free-এ deploy

1. Cloudflare **Free** account ব্যবহার করুন; payment method/paid plan চালু করবেন না।
2. `ya-career-agent-usage` নামে D1 তৈরি করে `wrangler.jsonc`-এ database ID বসান।
3. GitHub repository secrets-এ `CLOUDFLARE_API_TOKEN` (Workers Scripts edit + D1 edit) এবং variable-এ `CLOUDFLARE_ACCOUNT_ID` দিন।
4. যেসব free AI account ব্যবহার করবেন শুধু সেগুলোর নতুন API key Worker secret হিসেবে দিন:

   ```sh
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put GROQ_API_KEY
   npx wrangler secret put OPENROUTER_API_KEY
   ```

   প্রতিটি enabled provider-এর `*_FREE_TIER_CONFIRMED=true` কেবল account billing বন্ধ ও model free নিশ্চিত হলে দিন। Apps Script থেকে পুরোনো key বের করা যাবে না।
5. Admin ও encrypted request-এর জন্য Worker secrets তৈরি করুন:

   ```sh
   npx wrangler secret put ADMIN_PASSWORD
   npx wrangler secret put SESSION_SECRET
   npx wrangler secret put REQUEST_ENCRYPTION_KEY
   ```

   Admin password-এ অন্তত 20 random character, session key-তে অন্তত 32 character দিন। Request encryption key হবে 32 random byte-এর base64 রূপ। Key নিরাপদে backup রাখুন; হারালে পুরোনো request পড়া যাবে না। Chat-এ বা Git-এ secret দেবেন না।
6. Optional: Tavily free key `TAVILY_API_KEY` দিন; free account ও billing off নিশ্চিত করে তবেই `TAVILY_FREE_TIER_CONFIRMED=true` দিন। Optional `NTFY_TOPIC` random রাখুন।
7. Pending migration state যাচাই ও owner-side configuration শেষ না হওয়া পর্যন্ত deploy workflow চালাবেন না। প্রস্তুত হলে GitHub Actions থেকে **Deploy Youth Academy Career Agent → Run workflow** হাতে চালান। এখন workflow push-এ স্বয়ংক্রিয়ভাবে চলে না। Cloudflare token/account ID না থাকলে বা D1 ID placeholder থাকলে remote migration শুরুর আগেই preflight থামাবে।
8. Worker URL-এর `/healthz`, `/`, `/admin.html` খুলুন। Admin login করে manual Blogger feed sync চালান।
9. [`public/blogger-install.html`](public/blogger-install.html)-এর snippet-এ Worker URL বসিয়ে Blogger-এ **Layout → Add a Gadget → HTML/JavaScript**-এ paste করুন। এটি opportunity banner সরায় না। Private/signed-out browser-এ site test করুন।

## Environment variables

| নাম | কাজ |
| --- | --- |
| `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` | Worker secret হিসেবে provider API key |
| `*_FREE_TIER_CONFIRMED` | Default false; free account ও billing বন্ধ নিশ্চিত হলে true |
| `ADMIN_PASSWORD` | Admin console password secret |
| `SESSION_SECRET` | Admin session HMAC secret |
| `REQUEST_ENCRYPTION_KEY` | AES-GCM request encryption key (32 bytes, base64) |
| `TAVILY_API_KEY` | Optional free web search secret |
| `TAVILY_FREE_TIER_CONFIRMED` | Optional search free account confirmation |
| `NTFY_TOPIC` | Optional notification topic secret; topic public |
| `CHAT_DAILY_LIMIT`, `*_DAILY_CAP` | App-protection caps; provider quota-এর প্রতিশ্রুতি নয় |
| `ALLOWED_EMBED_ORIGINS` | Exact public HTTPS Blogger origin |

## Local check

Node.js 22+ লাগবে:

```sh
npm run verify
npx wrangler d1 migrations apply ya-career-agent-usage --local
npx wrangler dev
```

Local secret `.dev.vars`-এ রাখুন; Git-এ commit করবেন না। Provider account test না করে `*_FREE_TIER_CONFIRMED` true করবেন না।

## Admin কাজ

- Worker-এর `/admin.html` খুলে `ADMIN_PASSWORD` secret দিয়ে sign in করুন।
- Service request কেবল visitor review করে explicit checkbox দিলে জমা হয়। Admin status বদলাতে বা encrypted payload delete করতে পারেন।
- Article feed প্রতিদিন 03:00 UTC / সকাল 9টা Dhaka time-এ sync হয়; Admin থেকে manual sync-ও করা যায়।
- FAQ, feedback, usage, provider order/caps দেখা যায়। API key ও account billing browser-এ দেখা/পরিবর্তন হয় না।
- D1-এ chat transcript রাখা হয় না। Service request payload 180 দিন পর মুছে যায়। Encryption key নিরাপদে backup রাখুন।

## সৎ verification

`npm run verify` syntax, API/security, provider routing, encryption/session এবং widget source checks চালায়। Local tests দিয়ে account free eligibility, live deployment, provider availability, আলাদা Gmail profile-এ live result, বা Blogger-এ snippet বসানো হয়েছে—এগুলো প্রমাণ হয় না। Live কাজ সম্পন্ন বলার আগে Worker URL ও anonymous chat হাতে পরীক্ষা করতে হবে।

# Youth Academy Career Agent — বাংলা সেটআপ

এটি Youth Academy visitor consultant-এর open-source code। Chat UI এবং API একই Cloudflare Worker থেকে serve হয়। ফলে visitor-এর Gmail/Chrome profile-এর উপর chat খোলা নির্ভর করে না; Google Apps Script URL-ও আর লাগে না।

## কী আছে

- বাংলা ও ইংরেজিতে scholarship/admission/job খোঁজা, CV ও motivation-letter draft, mock interview, tutoring, study plan ও career guidance।
- Opportunity প্রশ্নে DuckDuckGo search এবং Youth Academy public RSS feed থেকে discovery তথ্য। চূড়ান্ত তথ্য official source-এ যাচাই করতে বলা হয়।
- Free-provider fallback: Gemini Developer API → Groq → OpenRouter `openrouter/free`। কোনো paid-model fallback code-এ নেই। সব visitor একই provider free quota ভাগ করবে; তাই daily limit ও provider availability থাকবে।
- Cloudflare D1-এ শুধু daily counter থাকে; visitor-এর message, IP বা chat history সংরক্ষণ হয় না। Chat history শুধু visitor-এর বর্তমান browser tab-এ থাকে।
- আগের sloth chat UI-টাই Worker-এ serve হয়।

## GitHub ও free-tier deploy

1. এই project-এর file-গুলো root-এ রেখে GitHub-এ **public repository** তৈরি/upload করো।
2. Cloudflare Free account-এ Workers & Pages থেকে repository connect করো। Free plan-এই থাকো; billing/paid plan enable কোরো না।
3. `ya-career-agent-usage` নামে D1 database তৈরি করে তার ID `wrangler.jsonc`-এ `REPLACE_WITH_CLOUDFLARE_D1_DATABASE_ID`-এর জায়গায় বসাও।
4. সীমিত scope-এর Cloudflare API token বানিয়ে GitHub repository settings-এ secret `CLOUDFLARE_API_TOKEN` এবং variable `CLOUDFLARE_ACCOUNT_ID` যোগ করো।
5. নতুন free-tier provider key Cloudflare Worker Secrets-এ দাও—কখনো repository বা Blogger HTML-এ নয়:

   ```sh
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put GROQ_API_KEY
   npx wrangler secret put OPENROUTER_API_KEY
   ```

   পুরোনো Apps Script property থেকে key পড়া যাবে না; নতুন key বানাতে হবে। Gemini project-এ billing যুক্ত কোরো না; Groq/OpenRouter-এ credit কিনো না। Screenshot/chat-এ আগে key প্রকাশ হয়ে থাকলে সেটি revoke করে নতুন key দাও।
6. `main` branch-এর GitHub Actions workflow চালাও। সেটি D1 migration ও Worker deploy করবে। Worker URL হবে `https://ya-career-agent.<cloudflare-subdomain>.workers.dev`। URL খুলে `/healthz` দেখো এবং Blogger পরিবর্তনের আগে নতুন private browser session-এ chat-এ প্রশ্ন করে উত্তর আসা যাচাই করো।
7. Blogger-এর owner account-এ বর্তমান chat iframe-এর `src`-কে ওই Worker URL দিয়ে বদলাও। Sloth launcher, banner বা বাকি widget markup বদলাবে না।

## সীমা ও privacy

- Default-এ Dhaka দিনের সর্বোচ্চ 135টি incoming message। Free provider quota visitor-দের মধ্যে ভাগ হবে; সব attempt সফল হবে বা সারাক্ষণ free quota পাওয়া যাবে—এমন নিশ্চয়তা নেই।
- Provider free tier বা model পরিবর্তন হতে পারে। OpenRouter-এর `openrouter/free` যেকোনো উপলব্ধ free model নিতে পারে, তাই answer-এর মান পরিবর্তিত হতে পারে।
- D1-এ কেবল daily সংখ্যা জমা হবে। Prompt নির্বাচিত AI provider-এ এবং opportunity search DuckDuckGo-তে পাঠানো হয়। Password, পরিচয়পত্র নম্বর, payment details বা private documents পাঠাতে বলা যাবে না।
- Free billing নিশ্চিত রাখতে provider account-এ billing/credits চালু কোরো না। Cloudflare-এও Free plan-এই থাকো।

বিস্তারিত configuration, local run ও quota reference-এর জন্য [README.md](README.md) দেখো।

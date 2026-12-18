import { text, isValidHttpUrl } from './security.js';

export async function searchWeb(env, db, query) {
  if (!env.TAVILY_API_KEY || env.TAVILY_FREE_TIER_CONFIRMED !== 'true') return { configured: false, results: [] };
  const month = new Date().toISOString().slice(0, 7);
  const cap = bounded(env.TAVILY_MONTHLY_CAP, 900, 1000);
  const reserved = await db.prepare(`INSERT INTO monthly_usage(month,provider,calls) VALUES(?,?,1)
    ON CONFLICT(month,provider) DO UPDATE SET calls=calls+1 WHERE calls < ? RETURNING calls`)
    .bind(month,'tavily',cap).first();
  if (!reserved) return { configured: true, exhausted: true, results: [] };
  const safeQuery = cleanSearchQuery(query);
  if (!safeQuery) return { configured: true, results: [] };
  try {
    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: env.TAVILY_API_KEY, query: safeQuery, search_depth: 'basic', max_results: 5, include_answer: false }),
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) return { configured: true, exhausted: response.status === 429, results: [] };
    const data = await response.json();
    const results = (data.results || []).flatMap(item => {
      if (!isValidHttpUrl(item.url)) return [];
      const url = new URL(item.url);
      if (url.protocol !== 'https:') return [];
      return [{ title: text(item.title, 180), url: url.toString().slice(0, 500), excerpt: text(item.content, 500), label: 'Search result — verify details with the original organization' }];
    });
    return { configured: true, results };
  } catch {
    console.warn('Optional free search provider unavailable.');
    return { configured: true, results: [] };
  }
}

export function needsWebSearch(query) {
  return /\b(scholarship|fellowship|admission|university|internship|job|vacanc|opening|deadline|opportunit|apply|application|latest|current|find|search|hiring|program|competition|volunteer)\b|স্কলারশিপ|বৃত্তি|ভর্তি|বিশ্ববিদ্যালয়|ইন্টার্নশিপ|চাকরি|সুযোগ|ডেডলাইন|আবেদন|খুঁজে|নিয়োগ|প্রতিযোগিতা/i.test(query);
}

function cleanSearchQuery(value) {
  return text(value, 700)
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, ' ')
    .replace(/(?:\+?\d[\d().\-\s]{7,}\d)/g, ' ')
    .replace(/\b(?:passport|national\s*id|nid|date\s+of\s+birth|home\s+address)\s*[:#-]?\s*[^,;\n]+/gi, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 500);
}
function bounded(value, fallback, max) { const n=Number(value); return Number.isInteger(n)&&n>0?Math.min(n,max):fallback; }

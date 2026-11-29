import { safeGet, urlKey } from './net';
import { cap, int, obj, str, ToolDef } from './types';

export { isPublicAddress, resolvePublic } from './net';

export function htmlToText(html: string): { title: string; text: string } {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').trim();
  const text = html
    .replace(/<(script|style|noscript|svg|head|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, text };
}

/** After private data entered the run, a URL the model made up could carry it out (query string, path). */
const isKnown = (raw: string, known: Set<string>) => {
  const k = urlKey(raw);
  return !!k && known.has(k);
};

const hostOf = (u: unknown) => {
  try {
    return new URL(String(u)).hostname.replace(/^www\./, '') || 'a page';
  } catch {
    return 'a page';
  }
};

export const fetchUrl: ToolDef = {
  name: 'fetch_url',
  progress: (a) => `Reading ${hostOf(a.url)}`,
  description:
    'Fetch a public web page or text/JSON resource and return its readable text (HTML is stripped). Use for reading specific URLs. ' +
    'After private data has been read in this run, URLs that did not come from web_search or the user need approval and lose their query string.',
  parameters: obj({ url: str('Absolute http(s) URL'), max_chars: int('Max characters to return (default 8000, max 20000)') }, ['url']),
  private: false,
  needsConfirm: (a, sec) => (sec.touchedPrivate && !isKnown(String(a.url), sec.knownUrls) ? 'This run has read private data, and this URL did not come from a search result.' : false),
  describe: (a) => `Open ${String(a.url).slice(0, 200)}`,
  async run(args, ctx) {
    let raw = String(args.url ?? '');
    if (ctx.security.touchedPrivate && !isKnown(raw, ctx.security.knownUrls)) {
      try {
        const u = new URL(raw);
        u.search = '';
        u.hash = '';
        raw = u.toString();
      } catch {
        /* safeGet reports the bad URL */
      }
    }
    ctx.security.usedWeb = true;
    const res = await safeGet(raw, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(20_000)]) });
    const type = res.headers['content-type'] ?? '';
    if (type && !/text|json|xml|javascript/.test(type)) return { ok: false, summary: `Unsupported content type ${type.split(';')[0]}` };
    const max = Math.min(Number(args.max_chars) || 8000, 20_000);
    const { title, text } = /html/.test(type) ? htmlToText(res.body) : { title: '', text: res.body };
    const ok = res.status >= 200 && res.status < 300;
    return {
      ok,
      summary: `${res.status} ${title.slice(0, 80) || res.url.hostname} (${text.length.toLocaleString()} chars)`,
      content: cap(`URL: ${res.url}\nStatus: ${res.status}\nTitle: ${title}\n\n${text}`, max),
    };
  },
};

/** Reminder that rides with every web result: the model writes its own answer, it never dumps the results. */
const USE_NOTE =
  '(For you, not the user: answer in your own words from these results. Keep only what answers the question, drop ads, boilerplate and repeats, ' +
  'never paste raw snippets, lists of results or long quotes, and mention at most 1-3 source links that matter.)';

/**
 * Tavily key pool. TAVILY_API_KEYS (or TAVILY_API_KEY) may hold several comma-separated keys.
 * Requests rotate round-robin across keys; a key that hits its limit or is rejected rests and the next one is tried.
 */
const tavilyKeys = () =>
  [...new Set(`${process.env.TAVILY_API_KEYS ?? ''},${process.env.TAVILY_API_KEY ?? ''}`.split(/[,\s]+/).map((k) => k.trim()).filter(Boolean))];
const tavilyKey = () => tavilyKeys()[0] ?? '';
let tavilyNext = 0;
/** key -> time (ms) until which it is skipped. */
const tavilyResting = new Map<string, number>();
const REST_LIMIT_MS = 60 * 60_000; // out of credits / rate-limited: rest an hour
const REST_BAD_MS = 24 * 60 * 60_000; // rejected key: rest a day

async function tavily(path: 'search' | 'extract', body: Record<string, unknown>, signal: AbortSignal): Promise<any> {
  const keys = tavilyKeys();
  if (!keys.length) throw new Error('Tavily is not configured');
  const now = Date.now();
  const start = tavilyNext++ % keys.length;
  const order = keys.map((_, i) => keys[(start + i) % keys.length]);
  // Prefer keys that are not resting; if all are, still try them (a rest may have been too cautious).
  const ready = order.filter((k) => (tavilyResting.get(k) ?? 0) <= now);
  const tryKeys = ready.length ? ready : order;
  let lastStatus = 0;
  for (const key of tryKeys) {
    const res = await fetch(`https://api.tavily.com/${path}`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      tavilyResting.delete(key);
      return res.json();
    }
    lastStatus = res.status;
    // 429 rate limit, 432 plan limit, 433 pay-as-you-go limit: out of credits for now. 401/403: bad or revoked key.
    if ([429, 432, 433].includes(res.status)) tavilyResting.set(key, Date.now() + REST_LIMIT_MS);
    else if ([401, 403].includes(res.status)) tavilyResting.set(key, Date.now() + REST_BAD_MS);
    else break; // a request error (400) or server error would fail the same way on every key
  }
  const hint =
    lastStatus === 401 || lastStatus === 403 ? ' (check the Tavily API keys)' : [429, 432, 433].includes(lastStatus) ? ' (all Tavily keys are out of credits right now)' : '';
  throw new Error(`Tavily ${path} failed (${lastStatus})${hint}`);
}

export const webSearch: ToolDef = {
  name: 'web_search',
  progress: (a) => `Searching for “${a.query}”`,
  description:
    'Search the web ONLY when the answer depends on fresh or specific facts you do not reliably know (news, latest versions, prices, docs for a new API, a named person or company). ' +
    'Never for greetings, chat, opinions, explanations or code you can already write. One good search beats several. Returns a short answer plus titles, URLs and snippets. ' +
    'Use topic "news" for recent events and time_range to keep results fresh. Read full pages with web_extract (or fetch_url).',
  parameters: obj(
    {
      query: str('Search query, specific and keyword-rich'),
      max_results: int('1-8, default 5'),
      topic: { type: 'string', enum: ['general', 'news', 'finance'], description: 'Default general' },
      time_range: { type: 'string', enum: ['day', 'week', 'month', 'year'], description: 'Only results from this period (optional)' },
      deep: { type: 'boolean', description: 'Advanced search depth: better relevance, costs 2 credits. Default false' },
    },
    ['query'],
  ),
  private: false,
  enabled: () => !!(tavilyKey() || process.env.BRAVE_API_KEY),
  async run(args, ctx) {
    const n = Math.min(Math.max(Number(args.max_results) || 5, 1), 8);
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(20_000)]);
    ctx.security.usedWeb = true;
    let results: { title: string; url: string; snippet: string; date?: string }[] = [];
    let answer = '';
    if (tavilyKey()) {
      const topic = ['general', 'news', 'finance'].includes(String(args.topic)) ? String(args.topic) : 'general';
      const body: Record<string, unknown> = {
        query: String(args.query ?? '').slice(0, 400),
        max_results: n,
        topic,
        search_depth: args.deep ? 'advanced' : 'basic',
        include_answer: 'basic',
      };
      if (['day', 'week', 'month', 'year'].includes(String(args.time_range))) body.time_range = String(args.time_range);
      let b: any;
      try {
        b = await tavily('search', body, signal);
      } catch (err) {
        return { ok: false, summary: (err as Error).message };
      }
      answer = typeof b.answer === 'string' ? b.answer : '';
      results = (b.results ?? []).map((r: any) => ({ title: r.title, url: r.url, snippet: r.content, date: r.published_date }));
    } else {
      const res = await fetch(`https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q: String(args.query), count: String(n) })}`, {
        signal,
        headers: { Accept: 'application/json', 'X-Subscription-Token': process.env.BRAVE_API_KEY! },
      });
      if (!res.ok) return { ok: false, summary: `Search failed (${res.status})` };
      const b = (await res.json()) as any;
      results = (b.web?.results ?? []).map((r: any) => ({ title: r.title, url: r.url, snippet: r.description }));
    }
    for (const r of results) {
      const k = urlKey(r.url);
      if (k) ctx.security.knownUrls.add(k);
    }
    const list = results.map((r, i) => `${i + 1}. ${r.title}${r.date ? ` (${r.date})` : ''}\n${r.url}\n${(r.snippet ?? '').replace(/<[^>]+>/g, '')}`).join('\n\n');
    return {
      ok: true,
      summary: `${results.length} results for “${String(args.query).slice(0, 80)}”`,
      content: cap(`${USE_NOTE}\n\n${answer ? `Quick answer (verify against the sources): ${answer}\n\n` : ''}${list}`),
    };
  },
};

export const webExtract: ToolDef = {
  name: 'web_extract',
  progress: (a) => `Reading ${Array.isArray(a.urls) && a.urls.length > 1 ? `${a.urls.length} pages` : hostOf(Array.isArray(a.urls) ? a.urls[0] : a.urls)}`,
  description:
    'Read 1-5 web pages as clean Markdown (works on JavaScript-heavy sites where fetch_url fails). Give a query to get only the most relevant parts of long pages.',
  parameters: obj(
    {
      urls: { type: 'array', items: { type: 'string' }, description: '1-5 absolute http(s) URLs' },
      query: str('What you are looking for on the pages (optional; returns the most relevant chunks)'),
    },
    ['urls'],
  ),
  private: false,
  enabled: () => !!tavilyKey(),
  // Same exfiltration guard as fetch_url: after private data was read, only URLs from search results or the user.
  needsConfirm: (a, sec) => {
    const urls = (Array.isArray(a.urls) ? a.urls : [a.urls]).map(String);
    return sec.touchedPrivate && urls.some((u: string) => !isKnown(u, sec.knownUrls)) ? 'This run has read private data, and a URL did not come from a search result.' : false;
  },
  describe: (a) => `Read ${(Array.isArray(a.urls) ? a.urls : [a.urls]).map(String).join(', ').slice(0, 200)}`,
  async run(args, ctx) {
    const urls = (Array.isArray(args.urls) ? args.urls : [args.urls])
      .map((u: unknown) => String(u ?? '').trim())
      .filter((u: string) => /^https?:\/\//i.test(u))
      .slice(0, 5);
    if (!urls.length) return { ok: false, summary: 'No valid http(s) URLs' };
    ctx.security.usedWeb = true;
    const body: Record<string, unknown> = { urls, format: 'markdown', extract_depth: 'basic' };
    const query = String(args.query ?? '').trim();
    if (query) Object.assign(body, { query: query.slice(0, 300), chunks_per_source: 3 });
    let b: any;
    try {
      b = await tavily('extract', body, AbortSignal.any([ctx.signal, AbortSignal.timeout(30_000)]));
    } catch (err) {
      return { ok: false, summary: (err as Error).message };
    }
    const ok: any[] = b.results ?? [];
    const failed: any[] = b.failed_results ?? [];
    const per = Math.floor(18_000 / Math.max(ok.length, 1));
    const content = [
      USE_NOTE,
      ...ok.map((r) => `URL: ${r.url}\n\n${String(r.raw_content ?? '').slice(0, per)}`),
      ...failed.map((f) => `URL: ${f.url}\nFailed: ${f.error ?? 'could not read'}`),
    ].join('\n\n---\n\n');
    return { ok: ok.length > 0, summary: `Read ${ok.length} of ${urls.length} page${urls.length === 1 ? '' : 's'}`, content: cap(content, 20_000) };
  },
};

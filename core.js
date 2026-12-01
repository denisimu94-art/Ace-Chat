// Pure helpers: request building, streaming parser, formatting.
// No DOM access here, so the same file runs in the browser and in the Node tests.

export const API_URL = 'https://openrouter.ai/api/v1/chat/completions';

export const DEFAULT_SETTINGS = {
  apiKey: '',
  model: 'anthropic/claude-sonnet-4.5',
  systemPrompt: '',
  cacheTTL: '1h',          // '1h' | '5m' | 'off'
  maxTokens: 8192,
  temperature: '',         // '' = model default
  webSearch: true,
  webSearchMaxUses: 3,
  timestamps: true,
  contextWarnAt: 140000,   // prompt tokens; Sonnet 4.5 has a 200k window
};

export const TTL_MS = { '1h': 60 * 60 * 1000, '5m': 5 * 60 * 1000, off: 0 };

export const SUMMARY_REQUEST =
  'Unser Gespräch wird bald zu lang für dein Kontextfenster. Bitte schreib dir selbst eine Übergabe, ' +
  'damit du gleich nahtlos weitermachen kannst: worüber wir gesprochen haben, was gerade offen ist, ' +
  'wichtige Details, Namen und Entscheidungen, und wie die Stimmung zwischen uns ist. ' +
  'Schreib sie für dich selbst, in deiner eigenen Stimme. Sie ersetzt ab jetzt den bisherigen Verlauf, ' +
  'also lass nichts weg, was dir wichtig ist.';

function cacheControl(ttl) {
  if (ttl === 'off') return null;
  return ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
}

export function formatStamp(ts) {
  const d = new Date(ts);
  const days = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  const p = (n) => String(n).padStart(2, '0');
  return `${days[d.getDay()]}, ${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}, ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// Messages that are actually sent: everything after the last summary cut.
export function activeMessages(chat) {
  const start = chat.cutoff || 0;
  return chat.messages.slice(start).filter((m) =>
    !m.error && !m.pending && !m.kind &&
    (m.role === 'user' || (m.role === 'assistant' && (m.content || '').trim())));
}

export function systemText(chat, settings) {
  let s = (settings.systemPrompt || '').trim();
  if (chat.summary) {
    s += (s ? '\n\n---\n\n' : '') +
      'Übergabe aus dem bisherigen Verlauf dieses Gesprächs (von dir selbst geschrieben, bevor der ältere Verlauf ausgeblendet wurde):\n\n' +
      chat.summary.trim();
  }
  return s;
}

// Images first, text last (Anthropic's recommendation); the text part then carries the cache breakpoint.
function userParts(m, settings) {
  const parts = [];
  for (const img of m.images || []) parts.push({ type: 'image_url', image_url: { url: img } });
  let text = m.content || '';
  if (settings.timestamps && m.ts) text = `[${formatStamp(m.ts)}]` + (text ? `\n${text}` : '');
  parts.push({ type: 'text', text: text || '…' });
  return parts;
}

// Build the OpenRouter request body for a chat.
// Cache breakpoints: end of the system prompt, and the last two user messages
// (a rolling breakpoint; the older one is a safety net). Max 4 are allowed.
export function buildBody(chat, settings, extraUserText) {
  const cc = cacheControl(settings.cacheTTL);
  const messages = [];
  const sys = systemText(chat, settings);
  if (sys) {
    const block = { type: 'text', text: sys };
    if (cc) block.cache_control = cc;
    messages.push({ role: 'system', content: [block] });
  }
  const hist = activeMessages(chat).map((m) =>
    m.role === 'user'
      ? { role: 'user', content: userParts(m, settings) }
      : { role: 'assistant', content: [{ type: 'text', text: m.content || '…' }] }
  );
  if (extraUserText) hist.push({ role: 'user', content: [{ type: 'text', text: extraUserText }] });
  if (cc) {
    let marked = 0;
    for (let i = hist.length - 1; i >= 0 && marked < 2; i--) {
      if (hist[i].role !== 'user') continue;
      const parts = hist[i].content;
      parts[parts.length - 1] = { ...parts[parts.length - 1], cache_control: cc };
      marked++;
    }
  }
  messages.push(...hist);

  const body = {
    model: settings.model || DEFAULT_SETTINGS.model,
    messages,
    stream: true,
    max_tokens: Number(settings.maxTokens) || DEFAULT_SETTINGS.maxTokens,
    usage: { include: true },
    session_id: chat.id, // keeps the conversation on the same provider, so the cache is found again
  };
  const t = parseFloat(String(settings.temperature).replace(',', '.'));
  if (!Number.isNaN(t)) body.temperature = t;
  if (settings.webSearch) {
    body.tools = [{
      type: 'openrouter:web_search',
      parameters: { max_results: 5, max_uses: Number(settings.webSearchMaxUses) || 3 },
    }];
  }
  return body;
}

// Incremental parser for server-sent events.
export class SSEParser {
  constructor() { this.buf = ''; }
  feed(text) {
    this.buf += text;
    const out = [];
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).replace(/\r$/, '');
      this.buf = this.buf.slice(idx + 1);
      if (!line || line.startsWith(':')) continue;      // keep-alive comments
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') { out.push({ done: true }); continue; }
      try { out.push({ json: JSON.parse(data) }); } catch { /* partial or junk line */ }
    }
    return out;
  }
}

// Fold one streamed chunk into the running state of a reply.
export function applyChunk(st, j) {
  if (j.error) { st.error = j.error.message || JSON.stringify(j.error); return st; }
  if (j.id && !st.genId) st.genId = j.id;
  if (j.provider) st.provider = j.provider;
  if (j.model) st.model = j.model;
  const ch = j.choices && j.choices[0];
  if (ch) {
    const d = ch.delta || ch.message || {};
    if (d.tool_calls && d.tool_calls.length) st.gap = true;   // a web search happens between two text parts
    if (typeof d.content === 'string' && d.content) {
      st.content += joinPart(st.content, d.content, st.gap);
      st.gap = false;
    }
    for (const a of d.annotations || []) {
      const u = a.url_citation || a;
      if (u && u.url && !st.sources.some((s) => s.url === u.url)) st.sources.push({ url: u.url, title: u.title || u.url });
    }
    if (ch.finish_reason) st.finish = ch.finish_reason;
    if (ch.error) st.error = ch.error.message || String(ch.error);
  }
  if (j.usage) st.usage = j.usage;
  return st;
}

// Text before and after a web search arrives without a break in between ("…testen:Ha!").
// Add a paragraph break after a tool call, or when a sentence ends and the next starts with no space.
export function joinPart(prev, next, afterTool) {
  if (!prev || /\s$/.test(prev) || /^\s/.test(next)) return next;
  if (afterTool) return '\n\n' + next;
  if (/(:|[a-zäöüß]{2}[.!?…])$/.test(prev) && /^[A-ZÄÖÜ]/.test(next)) return '\n\n' + next;
  return next;
}

export function newReplyState() {
  return { content: '', sources: [], usage: null, provider: '', model: '', genId: '', finish: '', error: '' };
}

export function usageSummary(u) {
  if (!u) return null;
  const d = u.prompt_tokens_details || {};
  return {
    prompt: u.prompt_tokens || 0,
    completion: u.completion_tokens || 0,
    cacheRead: d.cached_tokens || 0,
    cacheWrite: d.cache_write_tokens || 0,
    cost: typeof u.cost === 'number' ? u.cost : null,
  };
}

export function fmtInt(n) {
  return Math.round(n).toLocaleString('de-DE');
}

export function fmtTokens(n) {
  if (n >= 1000) return (n / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' k';
  return String(n);
}

export function fmtCost(usd) {
  if (usd == null) return '';
  if (usd < 0.01) return (usd * 100).toLocaleString('de-DE', { maximumFractionDigits: 2 }) + ' ct';
  return usd.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 3 }) + ' $';
}

// How long the cache of this chat stays warm, in ms (0 = cold or caching off).
export function cacheRemaining(chat, settings, now = Date.now()) {
  const ttl = TTL_MS[settings.cacheTTL] || 0;
  if (!ttl || !chat || !chat.lastRequestAt) return 0;
  return Math.max(0, chat.lastRequestAt + ttl - now);
}

export function friendlyError(status, text) {
  let msg = text;
  try { const j = JSON.parse(text); msg = (j.error && (j.error.message || j.error.code)) || text; } catch { /* plain text */ }
  const map = {
    401: 'Der OpenRouter-Schlüssel stimmt nicht (oder fehlt). Schau in den Einstellungen nach.',
    402: 'Nicht genug Guthaben bei OpenRouter, oder das Limit des Schlüssels ist erreicht.',
    403: 'OpenRouter hat die Anfrage abgelehnt.',
    408: 'Zeitüberschreitung. Versuch es noch einmal.',
    429: 'Zu viele Anfragen auf einmal. Kurz warten, dann noch einmal.',
    502: 'Der Anbieter hinter OpenRouter antwortet gerade nicht. Gleich noch einmal versuchen.',
    503: 'Gerade ist kein Anbieter für dieses Modell erreichbar.',
  };
  return (map[status] ? map[status] + ' ' : '') + `(${status}: ${String(msg).slice(0, 300)})`;
}

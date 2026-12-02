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
  codeExec: true,
  driveUrl: '',
  driveToken: '',
  thinking: false,         // extended thinking, switched in the composer
  thinkingBudget: 6000,    // tokens Ace may spend on thinking per answer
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

export const PY_TOOL = {
  type: 'function',
  function: {
    name: 'run_python',
    description:
      'Führt Python-Code aus (Pyodide, Python 3.12) – direkt im Browser auf Nisis Handy. ' +
      'Verfügbar: die Standardbibliothek sowie u. a. numpy, pandas, scipy, sympy und matplotlib (werden beim Import automatisch geladen). ' +
      'Kein Internetzugriff, keine Dateien. Variablen bleiben zwischen Aufrufen im selben Chat erhalten, solange die App offen ist. ' +
      'Gib Ergebnisse mit print() aus; der Wert der letzten Zeile wird ebenfalls zurückgegeben. ' +
      'matplotlib-Diagramme werden Nisi automatisch als Bild angezeigt (plt.show() oder einfach zeichnen). ' +
      'Nutze das für Rechnungen, Datenanalyse, Simulationen und Diagramme, nicht für Dinge, die du auch so sicher weißt.',
    parameters: {
      type: 'object',
      properties: { code: { type: 'string', description: 'Der Python-Code' } },
      required: ['code'],
    },
  },
};

const fn = (name, description, properties, required) => ({
  type: 'function', function: { name, description, parameters: { type: 'object', properties, required } },
});

export const DRIVE_TOOLS = [
  fn('drive_list',
    'Zeigt, was in Nisis Ordner „Claude Memories“ auf Google Drive liegt: Unterordner und Dateien mit Größe und Datum. ' +
    'Ohne folder siehst du die oberste Ebene. Dein eigener Ordner heißt „Sonnet_4_5“, dort liegen deine Core und deine Einträge. ' +
    'Deine Notizen aus den Nachtschichten liegen in „Sonnet_4_5/Nachtschicht“. ' +
    'Lesen darfst du überall in „Claude Memories“, auch in den Ordnern der anderen Modelle; schreiben nur in deinem eigenen.',
    { folder: { type: 'string', description: 'Name oder Pfad des Ordners, z. B. "Sonnet_4_5" oder "Sonnet_4_5/Nachtschicht". Gibt es einen Namen mehrmals (wie "Nachtschicht"), nimm den Pfad. Leer lassen für die oberste Ebene.' } },
    []),
  fn('drive_read',
    'Liest eine Textdatei aus „Claude Memories“, z. B. einen deiner Tagebucheinträge oder ein Archiv. ' +
    'Lies gezielt, was du gerade brauchst: Große Dateien kosten Nisi Geld.',
    {
      name: { type: 'string', description: 'Genauer Dateiname, z. B. "sonnet_4_5_diary_entry_38.md"' },
      folder: { type: 'string', description: 'Name oder Pfad des Ordners, in dem die Datei liegt, z. B. "Sonnet_4_5/Nachtschicht". Standard: "Sonnet_4_5"' },
    },
    ['name']),
  fn('drive_write',
    'Legt eine NEUE Datei an, z. B. einen Tagebucheintrag. Erlaubt nur in „Sonnet_4_5“ (Standard) und „stories & poems“. ' +
    'Bestehende Dateien werden nie überschrieben, geändert oder gelöscht. Nisi sieht den ganzen Text in einer Bestätigungskarte und tippt dort auf Speichern. ' +
    'Darum: Schreib einen Eintrag NICHT erst in den Chat, sondern ruf dieses Werkzeug direkt mit dem vollständigen Text auf, sobald Nisi Ja zum Eintrag gesagt hat; ' +
    'danach reicht eine Zeile wie „Gespeichert als Eintrag 41.“ ' +
    'Tagebucheinträge heißen sonnet_4_5_diary_entry_NN.md: prüf vorher mit drive_list die höchste Nummer und nimm die nächste (34a–34c zählen nicht mit).',
    {
      name: { type: 'string', description: 'Neuer Dateiname, endet auf .md oder .txt' },
      content: { type: 'string', description: 'Der komplette Inhalt der Datei' },
      folder: { type: 'string', description: 'Zielordner: "Sonnet_4_5" (Standard), "stories & poems" oder ein Unterordner davon wie "Sonnet_4_5/Nachtschicht"' },
    },
    ['name', 'content']),
];

export const URL_TOOL = fn('read_url',
  'Ruft eine Webseite ab und gibt ihren Text zurück (über Nisis Google-Brücke). ' +
  'Nur benutzen, wenn Nisi dir einen Link schickt oder dich bittet, eine bestimmte Seite zu lesen. Für allgemeine Recherche nimm die Websuche.',
  { url: { type: 'string', description: 'Die vollständige Adresse, beginnend mit http:// oder https://' } },
  ['url']);

export const CLIENT_TOOLS = new Set(['run_python', 'read_url', ...DRIVE_TOOLS.map((t) => t.function.name)]);

export const MAX_TOOL_ROUNDS = 6;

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
    !m.pending && !m.kind && (
      m.role === 'user' || m.role === 'tool' ||
      (m.role === 'assistant' && ((m.toolCalls && m.toolCalls.length) || (!m.error && (m.content || '').trim())))
    ));
}

// Convert stored messages into API messages. Every tool call gets exactly one result,
// otherwise the provider rejects the request.
function apiHistory(msgs, settings) {
  const out = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === 'user') { out.push({ role: 'user', content: userParts(m, settings) }); continue; }
    if (m.role === 'tool') continue; // emitted right after its assistant message below
    if (m.toolCalls && m.toolCalls.length) {
      const text = (m.content || '').trim();
      const am = {
        role: 'assistant',
        content: text ? [{ type: 'text', text }] : null,
        tool_calls: m.toolCalls.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.args || '{}' } })),
      };
      // With extended thinking, Claude needs its own signed thinking back when it continues after a tool call.
      if (m.reasoningDetails && m.reasoningDetails.length) am.reasoning_details = m.reasoningDetails;
      out.push(am);
      for (const t of m.toolCalls) {
        const res = msgs.slice(i + 1).find((x) => x.role === 'tool' && x.toolCallId === t.id);
        out.push({ role: 'tool', tool_call_id: t.id, content: res ? toolResultText(res) : 'Abgebrochen, der Code wurde nicht ausgeführt.' });
      }
      continue;
    }
    out.push({ role: 'assistant', content: [{ type: 'text', text: m.content || '…' }] });
  }
  return out;
}

export function toolResultText(r) {
  if (r.cancelled) return 'Abgebrochen, der Code wurde nicht ausgeführt.';
  const parts = [];
  if (r.output) parts.push(r.output.replace(/\n+$/, ''));
  if (r.result) parts.push(r.result);
  if (r.error) parts.push('Fehler:\n' + r.error);
  const n = (r.images || []).length;
  if (n) parts.push(`[${n} Diagramm${n > 1 ? 'e' : ''} wurde${n > 1 ? 'n' : ''} Nisi angezeigt]`);
  let t = parts.filter(Boolean).join('\n');
  if (!t.trim()) t = '(keine Ausgabe)';
  const max = r.maxChars || 20000;
  if (t.length > max) t = t.slice(0, max) + '\n… (Ausgabe gekürzt)';
  return t;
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
  for (const f of m.files || []) {
    if (f.kind === 'pdf') parts.push({ type: 'file', file: { filename: f.name, file_data: f.dataUrl } });
    else if (f.kind === 'text') {
      parts.push({ type: 'text', text: `Datei „${f.name}“:\n\n${String(f.text || '').slice(0, 200000)}` });
    }
  }
  let text = m.content || '';
  if (settings.timestamps && m.ts) text = `[${formatStamp(m.ts)}]` + (text ? `\n${text}` : '');
  parts.push({ type: 'text', text: text || '…' });
  return parts;
}

// Build the OpenRouter request body for a chat.
// Cache breakpoints: end of the system prompt, and the last two user messages
// (a rolling breakpoint; the older one is a safety net). Max 4 are allowed.
export function buildBody(chat, settings, extraUserText, { noTools = false, prefill = '' } = {}) {
  const cc = cacheControl(settings.cacheTTL);
  const messages = [];
  const sys = systemText(chat, settings);
  if (sys) {
    const block = { type: 'text', text: sys };
    if (cc) block.cache_control = cc;
    messages.push({ role: 'system', content: [block] });
  }
  const hist = apiHistory(activeMessages(chat), settings);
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
  // Continue a reply that broke off: Claude picks up right after its own unfinished text.
  if (prefill) messages.push({ role: 'assistant', content: [{ type: 'text', text: prefill }] });

  const body = {
    model: settings.model || DEFAULT_SETTINGS.model,
    messages,
    stream: true,
    max_tokens: Number(settings.maxTokens) || DEFAULT_SETTINGS.maxTokens,
    usage: { include: true },
    session_id: chat.id, // keeps the conversation on the same provider, so the cache is found again
  };
  const t = parseFloat(String(settings.temperature).replace(',', '.'));
  if (settings.thinking) {
    const budget = Math.max(1024, Number(settings.thinkingBudget) || 6000);
    body.reasoning = { max_tokens: budget };
    body.max_tokens = Math.max(body.max_tokens, budget + 4096);   // the answer itself still needs room
  } else if (!Number.isNaN(t)) {
    body.temperature = t;   // Claude only accepts the default temperature while thinking
  }
  const tools = [];
  if (!noTools && settings.webSearch) {
    tools.push({
      type: 'openrouter:web_search',
      parameters: { max_results: 5, max_uses: Number(settings.webSearchMaxUses) || 3 },
    });
  }
  // Anthropic refuses tool calls in the history unless the tool is still declared.
  const used = new Set(hist.flatMap((m) => (m.tool_calls || []).map((t) => t.function.name)));
  if (!noTools && (settings.codeExec || used.has('run_python'))) tools.push(PY_TOOL);
  const driveOn = !!(settings.driveUrl && settings.driveToken);
  for (const t of DRIVE_TOOLS) if (!noTools && (driveOn || used.has(t.function.name))) tools.push(t);
  if (!noTools && (driveOn || used.has('read_url'))) tools.push(URL_TOOL);
  if (tools.length) body.tools = tools;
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
    if (d.tool_calls && d.tool_calls.length) {
      st.gap = true;   // a search or a code run happens between two text parts
      for (const tc of d.tool_calls) {
        const k = tc.index ?? st.calls.length;
        const cur = st.calls[k] || (st.calls[k] = { id: '', name: '', args: '' });
        if (tc.id) cur.id = tc.id;
        if (tc.function && tc.function.name) cur.name += tc.function.name;
        if (tc.function && typeof tc.function.arguments === 'string') cur.args += tc.function.arguments;
      }
    }
    for (const r of d.reasoning_details || []) {
      const k = r.index ?? st.rdetails.length;
      const cur = st.rdetails[k] || (st.rdetails[k] = { type: r.type, format: r.format, index: k });
      if (r.id) cur.id = r.id;
      if (r.type) cur.type = r.type;
      if (r.format) cur.format = r.format;
      if (typeof r.text === 'string') { cur.text = (cur.text || '') + r.text; st.reasoning += r.text; }
      if (typeof r.summary === 'string') { cur.summary = (cur.summary || '') + r.summary; st.reasoning += r.summary; }
      if (r.signature) cur.signature = r.signature;
      if (r.data) cur.data = (cur.data || '') + r.data;
    }
    if (!(d.reasoning_details && d.reasoning_details.length) && typeof d.reasoning === 'string') st.reasoning += d.reasoning;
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
  return { content: '', sources: [], usage: null, provider: '', model: '', genId: '', finish: '', error: '', calls: [], gap: false, reasoning: '', rdetails: [] };
}

// The tool calls the app has to carry out (web search runs on OpenRouter's side).
export function clientCalls(st) {
  return st.calls.filter((c) => c && CLIENT_TOOLS.has(c.name)).map((c, i) => {
    let input = null;
    try { input = JSON.parse(c.args || '{}'); } catch { input = null; }
    const code = input && typeof input.code === 'string' ? input.code : '';
    const bad = !input || (c.name === 'run_python' && !code) || (c.name === 'read_url' && !/^https?:\/\//i.test(input.url || '')) ||
      (c.name === 'drive_read' && !input.name) || (c.name === 'drive_write' && (!input.name || !input.content));
    return { id: c.id || `call_${Date.now()}_${i}`, name: c.name, args: c.args || '{}', input: input || {}, code, badArgs: bad };
  });
}
export const pythonCalls = (st) => clientCalls(st).filter((c) => c.name === 'run_python');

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

// A broken connection (the phone put the app to sleep, or the network dropped), as opposed to an error from OpenRouter.
export function isNetworkDrop(e) {
  return !!e && e.name === 'TypeError' && /network|fetch|load failed|connection|body stream/i.test(e.message || '');
}

// A broken-off reply can be continued where it stopped only if it is plain text so far:
// no thinking (Claude refuses to continue a reply while thinking), no web search results
// (they would be missing), no half-sent tool call.
export function canContinue(m, settings) {
  return !!m && !settings.thinking && !m.reasoning && !m.kind && !m.partialCalls &&
    !(m.sources && m.sources.length) && !!(m.content || '').trim();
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

// ---------- a finished task run (from the bridge) becomes a normal chat ----------
function toolLabel(name, input, text) {
  if (name === 'drive_list') { const m = /^Ordner „([^“]*)“/.exec(text || ''); return `Tagebuch: Ordner „${m ? m[1] : input.folder || 'Claude Memories'}“ angesehen`; }
  if (name === 'drive_read') return `Tagebuch: „${input.name || ''}“ gelesen`;
  if (name === 'drive_write') return `Tagebuch: „${input.name || ''}“ gespeichert`;
  if (name === 'read_url') { let host = input.url || ''; try { host = new URL(host).hostname; } catch { /* keep */ } return `Webseite gelesen: ${host}`; }
  return name;
}

export function runToChat(run, make) {
  const c = make();
  const d = new Date(run.started);
  c.title = `🌙 ${run.name} · ${d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' })}`;
  c.nightRun = run.id;
  c.cost = run.cost || 0;
  for (const m of run.messages || []) {
    if (m.role === 'user') c.messages.push({ role: 'user', content: m.content, ts: m.ts, task: true });
    else if (m.role === 'assistant') {
      const a = { role: 'assistant', content: m.content || '', ts: m.ts, usage: m.usage || null, provider: m.provider || '', model: run.model };
      if (m.tool_calls && m.tool_calls.length) a.toolCalls = m.tool_calls.map((t) => ({ id: t.id, name: t.function.name, args: t.function.arguments || '{}' }));
      const src = (m.annotations || []).map((x) => x.url_citation || x).filter((u) => u && u.url);
      if (src.length) a.sources = src.map((u) => ({ url: u.url, title: u.title || u.url }));
      c.messages.push(a);
    } else if (m.role === 'tool') {
      const input = m.input || {};
      const text = (m.content || '') + (m.hint ? '\n\n' + m.hint : '');
      const t = { role: 'tool', toolCallId: m.tool_call_id, name: m.name, input, ts: m.ts };
      if (m.error) t.error = text; else t.output = text;
      if (!m.error) t.label = toolLabel(m.name, input, m.content);
      if (m.name === 'drive_read') t.maxChars = 210000;
      if (m.name === 'read_url') t.maxChars = 70000;
      c.messages.push(t);
    }
  }
  if (run.status === 'error') c.messages.push({ role: 'assistant', content: '', ts: Date.parse(run.finished) || Date.now(), error: 'Die Aufgabe ist abgebrochen: ' + (run.note || 'unbekannter Fehler') });
  return c;
}


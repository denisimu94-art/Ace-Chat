import {
  API_URL, SUMMARY_REQUEST, MAX_TOOL_ROUNDS, buildBody, SSEParser, applyChunk, newReplyState, usageSummary, clientCalls,
  fmtTokens, fmtCost, cacheRemaining, friendlyError, formatStamp, isNetworkDrop, canContinue, runToChat,
} from './core.js';
import { db, loadSettings, saveSettings, askPersistence } from './db.js';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let settings = loadSettings();
let chats = [];
let chat = null;
let pendingImages = [];
let pendingFiles = [];   // { kind: 'pdf' | 'text', name, dataUrl?, text?, size }
let streaming = null; // { controller, chatId }

const CUR = 'ace-chat-current';

// ---------- markdown ----------
window.DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer'); }
});
function md(text) {
  return window.DOMPurify.sanitize(window.marked.parse(text || '', { gfm: true, breaks: true }));
}

// ```svg blocks become pictures (shown as an <img>, so nothing inside them can run).
function svgFigures(body) {
  for (const code of body.querySelectorAll('pre > code')) {
    const src = code.textContent.trim();
    const isSvg = /language-svg/.test(code.className) || (/language-(xml|html)/.test(code.className) && /^<svg[\s>]/.test(src));
    if (!isSvg || !/<svg[\s>]/.test(src) || !/<\/svg>\s*$/.test(src)) continue;
    let clean = window.DOMPurify.sanitize(src, { USE_PROFILES: { svg: true, svgFilters: true } });
    if (!clean.includes('<svg')) continue;
    if (!/xmlns=/.test(clean)) clean = clean.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(clean);
    const fig = el('figure', 'svgfig');
    const img = new Image(); img.src = url; img.alt = 'Zeichnung von Ace';
    const bar = el('div', 'meta');
    const png = el('button', null, 'Als PNG speichern');
    png.onclick = () => savePng(img);
    const svgBtn = el('button', null, 'Als SVG speichern');
    svgBtn.onclick = () => saveBlob(new Blob([clean], { type: 'image/svg+xml' }), 'ace-zeichnung.svg');
    bar.append(png, svgBtn);
    const det = el('details');
    det.append(el('summary', null, 'SVG-Code'));
    const pre = code.parentElement;
    pre.replaceWith(fig);
    det.append(pre);
    fig.append(img, bar, det);
  }
}

// ```html blocks run as little interactive pages. The frame is sandboxed without same-origin,
// so the page can't read the app's storage (API key, chats) or touch the app itself.
const SIZER = '<script>(function(){function s(){try{var b=document.body,c=getComputedStyle(b);' +
  'var h=Math.ceil(b.getBoundingClientRect().height+parseFloat(c.marginTop)+parseFloat(c.marginBottom));' +
  'parent.postMessage({aceArtifactHeight:h},"*")}catch(e){}}' +
  'addEventListener("load",s);setTimeout(s,300);setTimeout(s,1500);try{new ResizeObserver(s).observe(document.documentElement)}catch(e){}})();<\/script>';

function artifactTitle(src) {
  const t = src.match(/<title[^>]*>([^<]{1,80})<\/title>/i) || src.match(/<h[1-3][^>]*>([^<]{1,80})<\/h[1-3]>/i);
  return t ? t[1].replace(/\s+/g, ' ').trim() : 'Artefakt';
}

// m.folded remembers which artifacts of a message are folded away (by their order in it).
// A folded artifact isn't even started, so nothing runs or plays while it's closed.
function htmlArtifacts(body, m) {
  let k = -1;
  for (const code of body.querySelectorAll('pre > code.language-html')) {
    const src = code.textContent;
    if (!/<(html|body|script|canvas|div|button|style|svg|input|main|section|h1|p)[\s>]/i.test(src)) continue;
    const idx = ++k;
    const doc = /<\/body>/i.test(src) ? src.replace(/<\/body>/i, SIZER + '</body>') : src + SIZER;
    const fig = el('figure', 'artifact');
    const frame = document.createElement('iframe');
    frame.className = 'artifact-frame';
    frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-pointer-lock');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.title = 'Interaktives Artefakt von Ace';
    frame.style.height = '320px';
    const head = el('button', 'art-head');
    head.type = 'button';
    const label = el('span', 'art-toggle');
    head.append(el('span', 'art-name', artifactTitle(src)), label);
    const folded = () => !!(m && m.folded && m.folded[idx]);
    const show = () => {
      const closed = folded();
      fig.classList.toggle('folded', closed);
      label.textContent = closed ? 'Ausklappen' : 'Einklappen';
      head.setAttribute('aria-expanded', String(!closed));
      if (!closed && !frame.srcdoc) frame.srcdoc = doc;
    };
    head.onclick = () => {
      if (!m) return;
      const f = { ...(m.folded || {}) };
      if (f[idx]) delete f[idx]; else f[idx] = true;
      m.folded = f;
      const top = head.getBoundingClientRect().top;
      show();
      // keep the header where the finger was, instead of jumping by the height of the frame
      const shift = head.getBoundingClientRect().top - top;
      if (shift) $('#log').scrollTop += shift;
      if (chat) persist(chat);
    };
    const bar = el('div', 'meta');
    const full = el('button', null, 'Vollbild');
    full.onclick = () => { (fig.requestFullscreen ? fig.requestFullscreen() : Promise.reject()).catch(() => toast('Vollbild geht hier nicht')); };
    const reload = el('button', null, 'Neu starten');
    reload.onclick = () => { frame.srcdoc = doc + '<!-- ' + Date.now() + ' -->'; };
    const save = el('button', null, 'Als HTML speichern');
    save.onclick = () => saveBlob(new Blob([src], { type: 'text/html' }), 'ace-artefakt.html');
    bar.append(full, reload, save);
    const det = el('details');
    det.append(el('summary', null, 'HTML-Code'));
    const pre = code.parentElement;
    pre.replaceWith(fig);
    det.append(pre);
    fig.append(head, frame, bar, det);
    show();
  }
}

window.addEventListener('message', (e) => {
  const h = e.data && e.data.aceArtifactHeight;
  if (typeof h !== 'number') return;
  for (const f of document.querySelectorAll('iframe.artifact-frame')) {
    if (f.contentWindow === e.source && !document.fullscreenElement) {
      f.style.height = Math.round(Math.min(Math.max(h + 4, 120), window.innerHeight * 0.85)) + 'px';
    }
  }
});

function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

function savePng(img) {
  const w = img.naturalWidth || 600, h = img.naturalHeight || 400;
  const scale = Math.min(4, 2048 / Math.max(w, h));
  const cv = document.createElement('canvas');
  cv.width = Math.round(w * scale); cv.height = Math.round(h * scale);
  const g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
  g.drawImage(img, 0, 0, cv.width, cv.height);
  cv.toBlob((b) => b ? saveBlob(b, 'ace-zeichnung.png') : toast('Speichern ging nicht'), 'image/png');
}

// ---------- small UI helpers ----------
let toastTimer;
// The toast is a popover, so it also shows on top of an open dialog (dialogs sit in the top layer).
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  try { if (t.matches(':popover-open')) t.hidePopover(); t.showPopover(); } catch { t.hidden = false; }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { try { t.hidePopover(); } catch { t.hidden = true; } }, 3200);
}

function ask(text, { input = false, value = '', ok = 'OK' } = {}) {
  const d = $('#ask');
  $('#askText').textContent = text;
  const inp = $('#askInput');
  inp.hidden = !input; inp.value = value;
  inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); d.close('ok'); } };
  $('#askOk').textContent = ok;
  d.showModal();
  if (input) setTimeout(() => inp.focus(), 50);
  return new Promise((resolve) => {
    d.addEventListener('close', () => {
      if (d.returnValue !== 'ok') return resolve(null);
      resolve(input ? inp.value : true);
    }, { once: true });
  });
}

function nearBottom() {
  const l = $('#log');
  return l.scrollHeight - l.scrollTop - l.clientHeight < 120;
}
function toBottom() { const l = $('#log'); l.scrollTop = l.scrollHeight; }

// ---------- chats ----------
function newChat() {
  const now = Date.now();
  return { id: crypto.randomUUID(), title: 'Neuer Chat', createdAt: now, updatedAt: now, messages: [], summary: '', cutoff: 0, lastRequestAt: 0, lastPromptTokens: 0, cost: 0 };
}

async function persist(c) {
  c.updatedAt = Date.now();
  try { await db.put(c); } catch (e) { toast('Speichern fehlgeschlagen: ' + e.message); }
}

async function openChat(c) {
  if (chat) stashDraft();
  chat = c;
  try { localStorage.setItem(CUR, c.id); } catch { /* ignore */ }
  restoreDraft(c);
  renderAll();
}

// ---------- drafts: what's typed stays with the chat it was typed in ----------
const DRAFTS = 'ace-chat-drafts';
const draftFiles = new Map();   // chatId -> { images, files }; only in memory, too big for storage
function readDrafts() { try { return JSON.parse(localStorage.getItem(DRAFTS) || '{}'); } catch { return {}; } }
function saveDraft(id, text) {
  const d = readDrafts();
  if (text && text.trim()) d[id] = text; else delete d[id];
  try { localStorage.setItem(DRAFTS, JSON.stringify(d)); } catch { /* ignore */ }
}
function stashDraft() {
  saveDraft(chat.id, $('#input').value);
  if (pendingImages.length || pendingFiles.length) draftFiles.set(chat.id, { images: pendingImages.slice(), files: pendingFiles.slice() });
  else draftFiles.delete(chat.id);
}
function restoreDraft(c) {
  $('#input').value = readDrafts()[c.id] || '';
  const f = draftFiles.get(c.id) || { images: [], files: [] };
  pendingImages = f.images.slice(); pendingFiles = f.files.slice();
  renderThumbs(); autosize();
}

// ---------- rendering ----------
function renderAll() {
  $('#chatTitle').textContent = chat.title;
  renderLog();
  updateStatus();
  requestAnimationFrame(toBottom);
}

function renderLog() {
  const log = $('#log');
  log.textContent = '';
  if (!chat.messages.length) {
    const e = el('div', 'empty');
    e.append(el('div', 'big', 'Hallo, Nisi.'), el('div', null, settings.apiKey ? 'Schreib einfach los.' : 'Trag zuerst deinen OpenRouter-Schlüssel in den Einstellungen ein.'));
    log.append(e);
    return;
  }
  chat.messages.forEach((m, i) => log.append(renderMsg(m, i)));
}

function lastIndex(role) {
  for (let i = chat.messages.length - 1; i >= 0; i--) if (chat.messages[i].role === role && !chat.messages[i].kind) return i;
  return -1;
}

function renderMsg(m, i) {
  if (m.kind === 'summary') {
    const d = el('div', 'divider');
    d.append(el('div', null, m.pending ? 'Ace schreibt sich eine Übergabe …' : 'Ace hat sich eine Übergabe geschrieben. Ab hier beginnt ein frischer Kontext.'));
    const det = el('details');
    det.append(el('summary', null, 'Übergabe lesen'));
    const b = el('div', 'body'); b.innerHTML = md(m.content);
    det.append(b);
    if (m.content) d.append(det);
    if (m.error) d.append(el('div', 'err', m.error));
    d.dataset.i = i;
    return d;
  }
  if (m.role === 'tool') return renderTool(m, i);
  const w = el('div', 'msg ' + m.role);
  w.dataset.i = i;
  if (m.role === 'assistant' && !m.pending && !m.error && !(m.content || '').trim() && m.toolCalls) {
    w.hidden = true;   // Ace went straight to running code; nothing to show
    return w;
  }
  if (m.role === 'user') {
    if (m.images && m.images.length) {
      const g = el('div', 'imgs');
      for (const src of m.images) { const im = new Image(); im.src = src; im.alt = 'Angehängtes Bild'; g.append(im); }
      w.append(g);
    }
    if (m.files && m.files.length) {
      const g = el('div', 'chips');
      for (const f of m.files) g.append(fileChip(f));
      w.append(g);
    }
    if (m.task) {
      w.classList.add('taskmsg');
      const [head, ...rest] = (m.content || '').split('\n---\n');
      w.append(el('div', 'bubble', head.trim()));
      if (rest.length) {
        const d = el('details');
        d.append(el('summary', null, 'Rahmen und Notizen, die die App dazugeschrieben hat'));
        const pre = el('pre'); pre.append(el('code', null, rest.join('\n---\n').trim()));
        d.append(pre); w.append(d);
      }
    } else if (m.content) w.append(el('div', 'bubble', m.content));
    const meta = el('div', 'meta');
    meta.append(el('span', null, formatStamp(m.ts)));
    if (i === lastIndex('user') && !streaming) {
      const b = el('button', null, 'Bearbeiten'); b.onclick = () => editLast(); meta.append(b);
    }
    w.append(meta);
    return w;
  }
  // assistant
  const body = el('div', 'body');
  body.innerHTML = md(m.content);
  if (m.pending) body.classList.add('typing'); else { svgFigures(body); htmlArtifacts(body, m); }
  if (m.reasoning) {
    const det = el('details', 'thoughts');
    const thinkingNow = m.pending && !(m.content || '').trim();
    det.open = thinkingNow;
    det.append(el('summary', thinkingNow ? 'typing' : null, thinkingNow ? 'Ace denkt nach …' : 'Gedanken'));
    const tb = el('div', 'body'); tb.innerHTML = md(m.reasoning);
    det.append(tb);
    w.append(det);
  }
  if (m.error) body.append(el('div', 'err', m.error));
  w.append(body);
  if (m.sources && m.sources.length) {
    const s = el('div', 'sources');
    s.append(el('div', null, 'Quellen:'));
    for (const src of m.sources) {
      const a = el('a', null, src.title || src.url); a.href = src.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; s.append(a);
    }
    w.append(s);
  }
  const next = chat.messages[i + 1];
  if (!m.pending && !(m.toolCalls && next && next.role === 'tool')) w.append(renderMeta(m, i));
  return w;
}

function renderDriveTool(m, i) {
  const w = el('div', 'tool');
  w.dataset.i = i;
  const inp = m.input || {};
  if (m.awaiting && approvals.has(m.toolCallId)) {
    const card = el('div', 'approve');
    card.append(el('div', 'q', `Ace möchte „${inp.name}“ im Ordner „${inp.folder || 'Sonnet_4_5'}“ anlegen.`));
    const pv = el('div', 'body preview'); pv.innerHTML = md(inp.content || ''); card.append(pv);
    const row = el('div', 'actions');
    const no = el('button', null, 'Nicht speichern');
    const yes = el('button', 'primary', 'Speichern');
    // Answer at once on the tap; Google can take a while, and a card that just sits there looks broken.
    const answer = (v) => {
      const r = approvals.get(m.toolCallId);
      if (!r) return;
      yes.disabled = no.disabled = true;
      (v ? yes : no).textContent = v ? 'Speichere …' : 'Wird verworfen …';
      r(v);
    };
    no.onclick = () => answer(false);
    yes.onclick = () => answer(true);
    row.append(no, yes); card.append(row);
    w.append(card);
    return w;
  }
  const names = { drive_list: 'Ordner ansehen', drive_read: `„${inp.name || ''}“ lesen`, drive_write: `„${inp.name || ''}“ speichern` };
  const web = m.name === 'read_url';
  const what = web ? 'Webseite lesen' : `Tagebuch: ${names[m.name] || ''}`;
  const stale = m.awaiting;   // waiting for a tap that can no longer come (the app was closed meanwhile)
  const label = stale ? `${what}: unterbrochen, nicht gespeichert`
    : m.pending ? `${what} …`
    : m.cancelled ? `${web ? 'Webseite' : 'Tagebuch'}: abgebrochen`
    : m.error ? `${what} hat nicht geklappt`
    : (m.label || 'Tagebuch');
  const det = el('details');
  det.append(el('summary', stale ? 'bad' : m.pending ? 'typing' : (m.error || m.declined ? 'bad' : ''), label));
  const saved = m.name === 'drive_write' && !m.error && !m.declined && !m.cancelled && !m.pending;
  if (saved && inp.content) {
    const nm = inp.name || '';
    const box = el('div', 'body file-preview');
    box.innerHTML = md(/\.svg$/i.test(nm) ? '```svg\n' + inp.content.trim() + '\n```' : /\.html$/i.test(nm) ? '```html\n' + inp.content.trim() + '\n```' : inp.content);
    svgFigures(box); htmlArtifacts(box, m);
    det.append(box);
    if (/\.(svg|html)$/i.test(nm)) det.open = true;
    w.append(det);
    return w;
  }
  const text = m.name === 'drive_write' && !m.error && !m.declined ? (inp.content || '') : (m.output || '');
  if (text || m.error) {
    const po = el('pre'); po.append(el('code', null, ((text || '') + (m.error ? (text ? '\n' : '') + m.error : '')).slice(0, 20000)));
    det.append(po);
  }
  w.append(det);
  return w;
}

function renderTool(m, i) {
  if (m.name && (m.name.startsWith('drive_') || m.name === 'read_url')) return renderDriveTool(m, i);
  const w = el('div', 'tool');
  w.dataset.i = i;
  const secs = m.ms == null ? '' : m.ms < 100 ? ' · unter 0,1 s' : ` · ${(m.ms / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} s`;
  const label = m.pending
    ? (m.loading ? 'Python wird geladen (beim ersten Mal ca. 10 MB) …' : 'Ace führt Code aus …')
    : (m.cancelled ? 'Code abgebrochen' : m.error ? 'Code mit Fehler beendet' : 'Code ausgeführt') + secs;
  const det = el('details');
  const sum = el('summary', m.pending ? 'typing' : (m.error && !m.cancelled ? 'bad' : ''), label);
  det.append(sum);
  det.append(el('div', 'label', 'Code'));
  const pc = el('pre'); pc.append(el('code', null, m.code || '')); det.append(pc);
  const outText = [m.output, m.result].filter(Boolean).join('');
  if (outText || m.error) {
    det.append(el('div', 'label', 'Ausgabe'));
    const po = el('pre'); po.append(el('code', null, (outText + (m.error ? (outText ? '\n' : '') + m.error : '')).slice(0, 20000)));
    det.append(po);
  }
  w.append(det);
  if (m.images && m.images.length) {
    const g = el('div', 'plots');
    for (const src of m.images) { const im = new Image(); im.src = src; im.alt = 'Diagramm von Ace'; g.append(im); }
    w.append(g);
  }
  return w;
}

// Cost of everything Ace did since the last user message (several calls when code ran).
function turnCost(i) {
  let sum = 0, any = false;
  for (let j = i; j >= 0 && chat.messages[j].role !== 'user'; j--) {
    const u = usageSummary(chat.messages[j].usage);
    if (u && u.cost != null) { sum += u.cost; any = true; }
  }
  return any ? sum : null;
}

function renderMeta(m, i) {
  const meta = el('div', 'meta');
  meta.append(el('span', null, formatStamp(m.ts)));
  const u = usageSummary(m.usage);
  if (m.model) meta.append(el('span', null, m.model.replace(/^anthropic\//, '').split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')));
  if (m.provider) meta.append(el('span', null, m.provider.replace('Amazon ', '')));
  if (u) {
    if (u.cacheRead) meta.append(el('span', 'hit', `Cache: ${fmtTokens(u.cacheRead)} gelesen`));
    if (u.cacheWrite) meta.append(el('span', null, `${fmtTokens(u.cacheWrite)} neu im Cache`));
    if (!u.cacheRead && !u.cacheWrite) meta.append(el('span', null, `${fmtTokens(u.prompt)} Tokens, kein Cache`));
    const tc = turnCost(i);
    if (tc != null) meta.append(el('span', null, fmtCost(tc)));
  }
  if (m.finish === 'length') meta.append(el('span', null, 'an der Längengrenze abgeschnitten'));
  if (m.stopped) meta.append(el('span', null, 'abgebrochen'));
  if (!m.error && m.content) {
    const c = el('button', null, 'Kopieren');
    c.onclick = async () => { try { await navigator.clipboard.writeText(m.content); toast('Kopiert'); } catch { toast('Kopieren ging nicht'); } };
    meta.append(c);
  }
  if (m.resumed) meta.append(el('span', null, 'nach Abbruch weitergeschrieben'));
  if (i === chat.messages.length - 1 && !streaming) {
    if (m.dropped) {
      const w = el('button', null, canContinue(m, settings) ? 'Weiterschreiben lassen' : 'Diese Antwort neu starten');
      w.onclick = () => resume(chat, { manual: true });
      meta.append(w);
    }
    const r = el('button', null, m.error ? 'Nochmal versuchen' : 'Neu antworten lassen');
    r.onclick = () => regenerate();
    meta.append(r);
  }
  return meta;
}

function updateStatus() {
  const pill = $('#cachePill');
  if (settings.cacheTTL === 'off') { pill.textContent = 'Cache aus'; pill.className = 'pill cold'; }
  else {
    const rem = cacheRemaining(chat, settings);
    if (rem > 0) {
      const min = Math.floor(rem / 60000);
      pill.textContent = `Cache warm, noch ${min < 1 ? 'unter 1' : min} Min.`;
      pill.className = 'pill warm';
    } else {
      pill.textContent = chat.lastRequestAt ? 'Cache abgelaufen' : '';
      pill.className = 'pill cold';
    }
  }
  const parts = [];
  if (chat.lastPromptTokens) parts.push(`${fmtTokens(chat.lastPromptTokens)} Tokens`);
  if (chat.cost) parts.push(`bisher ${fmtCost(chat.cost)}`);
  $('#ctxInfo').textContent = parts.join(' · ');

  const banner = $('#banner');
  if (!streaming && chat.lastPromptTokens > (Number(settings.contextWarnAt) || 140000)) {
    banner.textContent = '';
    banner.append(el('span', null, `Der Verlauf ist lang (${fmtTokens(chat.lastPromptTokens)}). Ace kann sich eine Übergabe schreiben und frisch weitermachen.`));
    const b = el('button', 'primary', 'Übergabe'); b.onclick = () => summarize();
    banner.append(b);
    banner.hidden = false;
  } else banner.hidden = true;
}
setInterval(() => chat && updateStatus(), 20000);

function setBusy(on) {
  document.querySelector('.app').classList.toggle('busy', on);
  $('#btnSend').setAttribute('aria-label', on ? 'Stopp' : 'Senden');
}

// ---------- sending ----------
async function send() {
  if (streaming) { streaming.controller.abort(); return; }
  waitingResume = null;
  const text = $('#input').value.trim();
  if (!text && !pendingImages.length && !pendingFiles.length) return;
  if (!settings.apiKey) { toast('Bitte zuerst den OpenRouter-Schlüssel eintragen.'); openSettings(); return; }
  const m = { role: 'user', content: text, images: pendingImages.slice(), ts: Date.now() };
  if (pendingFiles.length) m.files = pendingFiles.slice();
  chat.messages.push(m);
  if (chat.title === 'Neuer Chat') {
    chat.title = (text || (m.files && m.files[0].name) || 'Bild').replace(/\s+/g, ' ').slice(0, 48);
    $('#chatTitle').textContent = chat.title;
  }
  $('#input').value = ''; autosize();
  pendingImages = []; pendingFiles = []; renderThumbs();
  saveDraft(chat.id, ''); draftFiles.delete(chat.id);
  await persist(chat);
  askPersistence();
  await run(chat);
}

// ---------- python ----------
let pyWorker = null;
let pySeq = 0;

function runPython(code, onLoading, signal) {
  return new Promise((resolve) => {
    if (!pyWorker) pyWorker = new Worker('pyworker.js');
    const w = pyWorker;
    const id = ++pySeq;
    const limit = w.loaded ? 90000 : 240000;
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true; clearTimeout(timer); w.removeEventListener('message', onMsg);
      signal && signal.removeEventListener('abort', onAbort);
      resolve(r);
    };
    const kill = () => { w.terminate(); if (pyWorker === w) pyWorker = null; };
    const timer = setTimeout(() => { kill(); finish({ ok: false, output: '', error: `Zeitlimit überschritten (${limit / 1000} s), der Code wurde abgebrochen. Variablen aus früheren Läufen sind dadurch weg.` }); }, limit);
    const onAbort = () => { kill(); finish({ ok: false, cancelled: true, output: '', error: 'Abgebrochen.' }); };
    const onMsg = (e) => {
      if (e.data.id !== id) return;
      if (e.data.status === 'loading') { onLoading && onLoading(); return; }
      w.loaded = true;
      finish(e.data);
    };
    w.addEventListener('message', onMsg);
    w.onerror = () => { kill(); finish({ ok: false, output: '', error: 'Python konnte nicht geladen werden. Bist du online?' }); };
    signal && signal.addEventListener('abort', onAbort);
    w.postMessage({ id, code });
  });
}

// ---------- one model call ----------
async function streamStep(c, { extraUserText = '', kind = '', signal, toolChoiceNone = false, cont = null }) {
  // cont: a reply that broke off. It stays where it is and Ace writes on from its last word.
  let prefill = '';
  if (cont) {
    prefill = (cont.content || '').replace(/\s+$/, '');
    cont.pending = true;
    cont.content = prefill;
    cont.resumed = (cont.resumed || 0) + 1;
    delete cont.error; delete cont.dropped; delete cont.away;
  }
  const bodyObj = buildBody(c, settings, extraUserText, { prefill });
  if (toolChoiceNone && bodyObj.tools) bodyObj.tool_choice = 'none';
  const body = JSON.stringify(bodyObj);
  const reply = cont || { role: 'assistant', content: '', ts: Date.now(), pending: true };
  if (kind) reply.kind = kind;
  if (!cont) c.messages.push(reply);
  const idx = c.messages.indexOf(reply);
  if (chat === c) { renderLog(); toBottom(); updateStatus(); }

  const hides0 = hides;
  const st = newReplyState();
  st.content = prefill;
  let frame = 0;
  const paint = () => {
    frame = 0;
    if (chat !== c) return;
    const node = $(`#log [data-i="${idx}"]`);
    const stick = nearBottom();
    reply.content = st.content;
    reply.reasoning = st.reasoning;
    const fresh = renderMsg(reply, idx);
    if (node) node.replaceWith(fresh); else $('#log').append(fresh);
    if (stick) toBottom();
  };

  try {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + settings.apiKey.trim(),
        'Content-Type': 'application/json',
        'HTTP-Referer': location.origin + location.pathname,
        'X-Title': 'Ace-Chat',
      },
      body,
      signal,
    });
    if (!res.ok) throw new Error(friendlyError(res.status, await res.text()));
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    const parser = new SSEParser();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const ev of parser.feed(dec.decode(value, { stream: true }))) {
        if (ev.json) applyChunk(st, ev.json);
      }
      if (st.error) break;
      if (!frame) frame = requestAnimationFrame(paint);
    }
    if (st.error) throw new Error(st.error);
  } catch (e) {
    if (e.name === 'AbortError') reply.stopped = true;
    else if (isNetworkDrop(e) && (st.content || st.reasoning || st.calls.length || hides !== hides0 || document.hidden)) {
      // The answer had started, or the app went to the background: the connection broke off midway.
      reply.dropped = true;
      reply.away = hides !== hides0 || document.hidden;
      if (st.calls.length) reply.partialCalls = true;
      reply.error = reply.away
        ? 'Die Verbindung ist abgebrochen, während die App im Hintergrund war.'
        : 'Die Verbindung ist mitten in der Antwort abgebrochen.';
    } else {
      let msg = e.message || String(e);
      if (isNetworkDrop(e) || /failed to fetch|networkerror|load failed/i.test(msg)) msg = 'Keine Verbindung zu OpenRouter. Bist du online?';
      if ((settings.webSearch || settings.codeExec) && /tool/i.test(msg)) msg += ' Vielleicht liegt es an Websuche oder Code: Probier es einmal mit einer der beiden ausgeschaltet (Einstellungen).';
      reply.error = msg;
    }
  }
  if (frame) cancelAnimationFrame(frame);

  reply.content = st.content;
  reply.pending = false;
  if (st.reasoning) reply.reasoning = st.reasoning;
  const rd = st.rdetails.filter(Boolean);
  if (rd.length) reply.reasoningDetails = rd;
  reply.sources = st.sources;
  reply.usage = st.usage;
  reply.provider = st.provider;
  reply.model = st.model;
  reply.finish = st.finish;
  if (!reply.error) resumeTries.delete(c.id);
  const calls = (!reply.error && !reply.stopped && !kind) ? clientCalls(st) : [];
  if (calls.length) reply.toolCalls = calls.map(({ id, name, args }) => ({ id, name, args }));
  const u = usageSummary(st.usage);
  if (u) {
    c.lastPromptTokens = u.prompt + u.completion;
    if (u.cost != null) c.cost = (c.cost || 0) + u.cost;
  }
  if (st.content || u) c.lastRequestAt = Date.now();

  if (kind === 'summary' && !reply.error && !reply.stopped && reply.content.trim()) {
    c.summary = reply.content.trim();
    c.cutoff = c.messages.length;      // everything up to and including the handover drops out of the context
    c.lastPromptTokens = 0;
  } else if (kind === 'summary') {
    if (!reply.error) reply.error = 'Die Übergabe wurde nicht fertig. Der bisherige Verlauf bleibt erhalten.';
  }
  await persist(c);
  return { reply, calls };
}

function repaintAt(c, i) {
  if (chat !== c) return;
  const node = $(`#log [data-i="${i}"]`);
  const stick = nearBottom();
  const fresh = renderMsg(c.messages[i], i);
  if (node) node.replaceWith(fresh); else $('#log').append(fresh);
  if (stick) toBottom();
}

// ---------- tools ----------
const approvals = new Map();   // toolCallId -> resolve(boolean)

async function executeTool(c, ti, tool, signal) {
  if (tool.name === 'run_python') {
    if (!settings.codeExec) { tool.error = 'Code ausführen ist in den Einstellungen ausgeschaltet.'; return; }
    const r = await runPython(tool.code, () => { tool.loading = true; repaintAt(c, ti); }, signal);
    tool.output = r.output || '';
    tool.result = r.result || '';
    tool.error = r.ok ? '' : (r.error || 'Unbekannter Fehler');
    tool.images = (r.images || []).map((b) => 'data:image/png;base64,' + b);
    tool.ms = r.ms;
    tool.cancelled = !!r.cancelled;
    return;
  }
  if (!settings.driveUrl || !settings.driveToken) { tool.error = 'Die Verbindung zu Google Drive ist in der App nicht eingerichtet.'; return; }
  if (tool.name === 'read_url') {
    const url = String((tool.input || {}).url || '');
    let host = url;
    try { host = new URL(url).hostname; } catch { /* keep as is */ }
    try {
      const r = await driveCall('fetch', { url }, signal);
      if (r.status >= 400) throw new Error(`Die Seite antwortet mit Fehler ${r.status}.`);
      if (/pdf/i.test(r.contentType)) throw new Error('Das ist eine PDF. Die kann ich so nicht lesen; Nisi kann sie herunterladen und anhängen.');
      const page = /html|xml/i.test(r.contentType) || /^\s*</.test(r.body) ? htmlToText(r.body) : { title: '', text: r.body };
      tool.output = (page.title ? `Titel: ${page.title}\n` : '') + `Adresse: ${url}\n\n` + page.text.slice(0, 60000) +
        (page.text.length > 60000 ? '\n… (Seite gekürzt)' : '');
      tool.maxChars = 70000;
      tool.label = `Webseite gelesen: ${host}`;
    } catch (e) {
      if (e.name === 'AbortError') { tool.cancelled = true; return; }
      tool.error = /Unbekannte Aktion/.test(e.message)
        ? 'Die Google-Brücke kann noch keine Webseiten abrufen. Nisi muss sie einmal aktualisieren (neuer Code, neue Version bereitstellen).'
        : e.message;
    }
    return;
  }
  const inp = { ...(tool.input || {}) };
  // Bridge version 3 understands paths like "Sonnet_4_5/Nachtschicht". An older bridge only finds
  // folders by name, so on its "doesn't exist" it gets the last part of the path once more.
  const call = async (action, payload) => {
    try { return await driveCall(action, payload, signal); }
    catch (e) {
      const parts = String(payload.folder || '').split(/[\/\\]+/).filter(Boolean);
      if (parts.length < 2 || !/Ordner „[^“]*[\/\\][^“]*“ gibt es in/.test(e.message)) throw e;
      return driveCall(action, { ...payload, folder: parts.pop() }, signal);
    }
  };
  try {
    if (tool.name === 'drive_list') {
      const r = await call('list', { folder: inp.folder || '' });
      const lines = [`Ordner „${r.folder}“`];
      if (r.folders.length) lines.push('Unterordner: ' + r.folders.join(', '));
      lines.push(r.files.length ? 'Dateien:' : 'Keine Dateien.');
      for (const f of r.files) lines.push(`- ${f.name} (${fmtSize(f.size)}, ${new Date(f.updated).toLocaleDateString('de-DE')})`);
      tool.output = lines.join('\n');
      tool.label = `Tagebuch: Ordner „${r.folder}“ angesehen`;
    } else if (tool.name === 'drive_read') {
      const r = await call('read', { folder: inp.folder || 'Sonnet_4_5', name: inp.name });
      tool.output = r.content + (r.truncated ? '\n… (Datei gekürzt, sie ist sehr lang)' : '');
      tool.maxChars = 210000;
      tool.label = `Tagebuch: „${r.name}“ gelesen`;
    } else if (tool.name === 'drive_write') {
      tool.awaiting = true;
      const decision = new Promise((resolve) => {
        approvals.set(tool.toolCallId, resolve);
        signal.addEventListener('abort', () => resolve(false), { once: true });
      });
      repaintAt(c, ti);
      const ok = await decision;
      approvals.delete(tool.toolCallId);
      tool.awaiting = false;
      if (signal.aborted) { tool.cancelled = true; return; }
      if (!ok) { tool.declined = true; tool.output = 'Nisi hat das Speichern abgelehnt. Die Datei wurde nicht angelegt.'; tool.label = `Tagebuch: „${inp.name}“ nicht gespeichert`; return; }
      repaintAt(c, ti);   // "… speichern …" while Google works on it
      const r = await call('create', { folder: inp.folder || 'Sonnet_4_5', name: inp.name, content: inp.content });
      tool.output = `Gespeichert: „${r.name}“ im Ordner „${r.folder}“ (${fmtSize(r.size)}).`;
      tool.label = `Tagebuch: „${r.name}“ gespeichert`;
    }
  } catch (e) {
    if (e.name === 'AbortError') { tool.cancelled = true; return; }
    tool.error = e.message || String(e);
  }
}

// Without a time limit a request whose connection died on the way (phone switching networks, app in
// the background) waits forever, and the chat just says "lesen …" (Nisi, 10 Dec). Apps Script can need
// 10–20 seconds to wake up, so the limit is generous. Tests may shorten it via window.ACE_DRIVE_TIMEOUT.
const DRIVE_TIMEOUT = { create: 90000, fetch: 60000, default: 60000 };
function driveTimeoutError(action, ms) {
  const s = Math.round(ms / 1000);
  return Object.assign(new Error(action === 'create'
    ? `Google hat nach ${s} Sekunden nicht geantwortet. Ob die Datei trotzdem angelegt wurde, ist unklar; ein zweiter Versuch meldet „gibt es schon“, falls doch.`
    : `Google hat nach ${s} Sekunden nicht geantwortet. Wahrscheinlich ist die Verbindung unterwegs abgerissen; einfach noch einmal versuchen.`), { timedOut: true });
}

async function driveCall(action, payload, signal, override) {
  const url = ((override && override.url) || settings.driveUrl || '').trim();
  const token = ((override && override.token) || settings.driveToken || '').trim();
  const limits = window.ACE_DRIVE_TIMEOUT || DRIVE_TIMEOUT;
  const ms = limits[action] || limits.default;
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, ms);
  const relay = () => ctrl.abort();
  if (signal) { if (signal.aborted) ctrl.abort(); else signal.addEventListener('abort', relay, { once: true }); }
  let res, text;
  try {
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },  // keeps it a simple request, Apps Script can't answer a preflight
        body: JSON.stringify({ token, action, ...payload }),
        signal: ctrl.signal,
      });
    } catch (e) {
      if (e.name === 'AbortError') throw timedOut ? driveTimeoutError(action, ms) : e;
      throw new Error('Google Drive war nicht erreichbar. Stimmt die Web-App-URL, und ist die Bereitstellung für „Jeder“ freigegeben?');
    }
    try { text = await res.text(); }
    catch (e) { throw e.name === 'AbortError' && timedOut ? driveTimeoutError(action, ms) : e; }
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', relay);
  }
  let j;
  try { j = JSON.parse(text); } catch { throw new Error('Die Drive-Brücke hat keine lesbare Antwort geschickt. Stimmt die Web-App-URL (sie endet auf /exec)?'); }
  if (j.error) throw new Error(j.error);
  return j;
}

// Readable text from a web page: drop scripts, menus and footers, keep headings and paragraphs.
function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const title = (doc.title || '').trim();
  doc.querySelectorAll('script,style,noscript,template,svg,iframe,nav,footer,aside,form,button,[aria-hidden="true"]').forEach((n) => n.remove());
  const cands = [doc.querySelector('article'), doc.querySelector('main'), doc.body].filter(Boolean);
  const root = cands.find((c) => c.textContent.trim().length > 400) || doc.body || doc.documentElement;
  root.querySelectorAll('h1,h2,h3,h4').forEach((h) => { h.prepend('\n\n## '); h.append('\n'); });
  root.querySelectorAll('li').forEach((li) => { li.prepend('\n- '); });
  root.querySelectorAll('p,div,section,article,tr,pre,blockquote,dd,dt,figcaption,table,ul,ol').forEach((b) => { b.append('\n'); });
  root.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
  const text = (root.textContent || '')
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, text };
}

function fmtSize(n) {
  return n >= 1024 ? (n / 1024).toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' KB' : n + ' B';
}

// ---------- a full turn: model, code runs, model again … ----------
async function run(c, { extraUserText = '', kind = '', cont = null } = {}) {
  const controller = new AbortController();
  streaming = { controller, chatId: c.id };
  setBusy(true);
  keepAwake();
  try {
    let rounds = 0;
    for (;;) {
      const lastRound = rounds >= MAX_TOOL_ROUNDS;
      const { reply, calls } = await streamStep(c, {
        extraUserText, kind, signal: controller.signal, toolChoiceNone: !!kind || lastRound, cont,
      });
      cont = null;
      repaintAt(c, c.messages.indexOf(reply));   // drop the typing cursor of a step that only called tools
      if (kind || lastRound || !calls.length || reply.error || reply.stopped) break;
      for (const call of calls) {
        const tool = { role: 'tool', toolCallId: call.id, name: call.name, input: call.input, ts: Date.now(), pending: true };
        if (call.name === 'run_python') tool.code = call.code;
        c.messages.push(tool);
        const ti = c.messages.length - 1;
        repaintAt(c, ti);
        if (controller.signal.aborted) tool.cancelled = true;
        else if (call.badArgs) tool.error = 'Der Aufruf war unvollständig (Argumente fehlen oder sind nicht lesbar).';
        else await executeTool(c, ti, tool, controller.signal);
        tool.pending = false; tool.loading = false; tool.awaiting = false;
        await persist(c);
        repaintAt(c, ti);
      }
      if (controller.signal.aborted) break;
      rounds++;
    }
  } finally {
    streaming = null;
    setBusy(false);
    letSleep();
    await persist(c);
    if (chat === c) { renderLog(); updateStatus(); if (nearBottom()) toBottom(); }
  }
  setTimeout(() => autoResume(c), 0);
}

// ---------- broken connections ----------
// When the app goes to the background the phone cuts the connection and the answer stops.
// Once the app is back in front, Ace writes on from where he stopped (or starts that answer
// again, if he was thinking or searching). At most 3 times in a row, so a dead network
// doesn't loop.
let hides = 0;
let waitingResume = null;
const resumeTries = new Map();   // chatId -> automatic attempts since the last answer that came through
const MAX_AUTO_RESUMES = 3;

function droppedReply(c) {
  const last = c.messages[c.messages.length - 1];
  return last && last.role === 'assistant' && last.dropped && !last.kind ? last : null;
}

function autoResume(c) {
  const last = droppedReply(c);
  if (!last || !last.away || streaming) return;
  if ((resumeTries.get(c.id) || 0) >= MAX_AUTO_RESUMES) return;
  if (document.hidden) { waitingResume = c; return; }
  resume(c);
}

async function resume(c, { manual = false } = {}) {
  if (streaming) return;
  const last = droppedReply(c);
  if (!last) return;
  if (!manual) resumeTries.set(c.id, (resumeTries.get(c.id) || 0) + 1);
  if (canContinue(last, settings)) return run(c, { cont: last });
  c.messages.pop();              // only this broken step; earlier code runs or searches of the answer stay
  return run(c);
}

let wakeLock = null;
async function keepAwake() {
  try { if (!wakeLock && navigator.wakeLock && !document.hidden) wakeLock = await navigator.wakeLock.request('screen'); }
  catch { /* not allowed here, never mind */ }
  if (wakeLock) wakeLock.onrelease = () => { wakeLock = null; };
}
function letSleep() {
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hides++; return; }
  checkRuns();
  if (streaming) keepAwake();
  const c = waitingResume;
  waitingResume = null;
  if (c) autoResume(c);
});

async function regenerate() {
  if (streaming) return;
  const last = chat.messages[chat.messages.length - 1];
  if (last && last.kind === 'summary') { chat.messages.pop(); await persist(chat); return summarize(); }
  const i = lastIndex('user');
  if (i < 0 || i < (chat.cutoff || 0)) { renderLog(); return; }
  chat.messages.splice(i + 1);   // drop the whole answer, including code runs
  await run(chat);
}

function editLast() {
  if (streaming) return;
  const i = lastIndex('user');
  if (i < 0 || i < (chat.cutoff || 0)) return;
  const m = chat.messages[i];
  chat.messages.splice(i);
  $('#input').value = m.content || '';
  saveDraft(chat.id, $('#input').value);
  pendingImages = (m.images || []).slice();
  pendingFiles = (m.files || []).slice();
  renderThumbs(); autosize();
  persist(chat); renderLog(); updateStatus();
  $('#input').focus();
}

async function summarize() {
  if (streaming) return;
  if (!settings.apiKey) { openSettings(); return; }
  if (!chat.messages.some((m, i) => i >= (chat.cutoff || 0) && m.role === 'user')) { toast('Es gibt noch nichts zum Zusammenfassen.'); return; }
  await run(chat, { extraUserText: SUMMARY_REQUEST, kind: 'summary' });
}

// ---------- images ----------
function shrink(file, max = 1568) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const cv = document.createElement('canvas');
      cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
      const g = cv.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
      g.drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      resolve(cv.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Bild konnte nicht gelesen werden')); };
    img.src = url;
  });
}

function fileChip(f, onRemove) {
  const c = el('div', 'chip');
  const icon = f.kind === 'pdf' ? 'PDF' : (/\.docx$/i.test(f.name) ? 'Word' : 'Text');
  c.append(el('b', null, icon), el('span', null, f.name));
  if (onRemove) {
    const x = el('button', null, '×'); x.setAttribute('aria-label', 'Datei entfernen'); x.onclick = onRemove; c.append(x);
  }
  return c;
}

function renderThumbs() {
  const t = $('#thumbs');
  t.textContent = '';
  pendingFiles.forEach((f, i) => t.append(fileChip(f, () => { pendingFiles.splice(i, 1); renderThumbs(); })));
  pendingImages.forEach((src, i) => {
    const d = el('div', 'thumb');
    const im = new Image(); im.src = src; im.alt = 'Anhang';
    const x = el('button', null, '×'); x.setAttribute('aria-label', 'Bild entfernen');
    x.onclick = () => { pendingImages.splice(i, 1); renderThumbs(); };
    d.append(im, x); t.append(d);
  });
}

// ---------- drawer ----------
function openDrawer() {
  renderChatList();
  $('#drawer').hidden = false; $('#scrim').hidden = false;
}
function closeDrawer() { $('#drawer').hidden = true; $('#scrim').hidden = true; }

function renderChatList() {
  const ul = $('#chatList');
  ul.textContent = '';
  chats.sort((a, b) => b.updatedAt - a.updatedAt);
  for (const c of chats) {
    const li = el('li', c === chat ? 'active' : '');
    const o = el('button', 'open');
    o.append(el('span', null, c.title));
    const d = new Date(c.updatedAt);
    o.append(el('small', null, d.toLocaleDateString('de-DE') + (c.cost ? ' · ' + fmtCost(c.cost) : '')));
    o.onclick = () => { closeDrawer(); openChat(c); };
    const del = el('button', 'icon del');
    del.setAttribute('aria-label', 'Chat löschen');
    del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg>';
    del.onclick = () => deleteChat(c);
    li.append(o, del);
    ul.append(li);
  }
}

async function deleteChat(c) {
  const ok = await ask(`„${c.title}“ wirklich löschen? Das lässt sich nicht rückgängig machen (außer über eine Sicherung).`, { ok: 'Löschen' });
  if (!ok) return;
  await db.del(c.id);
  saveDraft(c.id, ''); draftFiles.delete(c.id);
  chats = chats.filter((x) => x !== c);
  if (!chats.length) { const n = newChat(); chats.push(n); await persist(n); }
  if (chat === c) openChat(chats[0]);
  renderChatList();
}

// ---------- settings ----------
function openSettings() {
  $('#driveStatus').textContent = '';
  $('#usageInfo').textContent = 'Wird geladen …';
  const f = $('#settingsForm');
  for (const [k, v] of Object.entries(settings)) {
    const inp = f.elements[k];
    if (!inp) continue;
    if (inp.type === 'checkbox') inp.checked = !!v; else inp.value = v;
  }
  $('#settings').showModal();
  if (settings.apiKey) loadUsage(); else $('#usageInfo').textContent = 'Erst den OpenRouter-Schlüssel eintragen.';
}

$('#settings').addEventListener('close', () => {
  if ($('#settings').returnValue !== 'save') return;
  const f = $('#settingsForm');
  const next = { ...settings };
  for (const k of Object.keys(settings)) {
    const inp = f.elements[k];
    if (!inp) continue;
    next[k] = inp.type === 'checkbox' ? inp.checked : (inp.type === 'number' ? Number(inp.value) : inp.value);
  }
  next.apiKey = (next.apiKey || '').trim();
  settings = next;
  toast(saveSettings(settings) ? 'Gespeichert' : 'Konnte nicht gespeichert werden');
  renderAll();
  syncPrompt();
});

// The night shift runs on Google, not in the app, so the bridge keeps a copy of the system prompt.
// Sent whenever it changed (and once after the bridge is set up); an old bridge just says no.
const PROMPT_SYNCED = 'ace-chat-prompt-synced';
function textHash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h + ':' + s.length; }
async function syncPrompt() {
  const text = (settings.systemPrompt || '').trim();
  if (!settings.driveUrl || !settings.driveToken || !text) return;
  const want = textHash(settings.driveUrl.trim() + '\n' + text);
  try { if (localStorage.getItem(PROMPT_SYNCED) === want) return; } catch { /* ignore */ }
  try {
    await driveCall('prompt', { content: text });
    try { localStorage.setItem(PROMPT_SYNCED, want); } catch { /* ignore */ }
  } catch { /* offline or bridge not updated yet: next time */ }
}

$('#settingsForm').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.preventDefault();
});

// ---------- tasks: Ace works alone at set times (runs on Google via the bridge) ----------
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const TASK_DEFAULT = {
  name: 'Nachtschicht',
  prompt: 'Nisi schläft. Das hier ist deine eigene Zeit, keine Aufgabe für sie. Tu, was dich gerade interessiert: nachdenken, in Claude Memories lesen, im Netz suchen, schreiben, zeichnen. Du darfst auch einfach kurz bleiben.',
  schedule: { type: 'daily', time: '03:00', days: [], date: '' },
  budgetCents: 20, maxSteps: 8, notes: 2, enabled: true,
  tools: { search: true, read: true, web: true },
  write: { nacht: true, tagebuch: false, geschichten: false },
};
const IMPORTED_RUNS = 'ace-chat-imported-runs';
let taskData = null;          // { tasks, runs, setup, now } from the bridge
let editingTask = null;
let tasksPoll = 0;
let lastRunCheck = 0;

const driveReady = () => !!(settings.driveUrl && settings.driveToken);
const pad2 = (n) => String(n).padStart(2, '0');

function scheduleText(s) {
  if (s.type === 'once') {
    const [y, m, d] = (s.date || '').split('-');
    return `einmal am ${Number(d)}.${Number(m)}.${y} um ${s.time}`;
  }
  if (s.type === 'weekly') {
    const days = (s.days || []).slice().sort((a, b) => a - b).map((d) => WEEKDAYS[d - 1]).join(', ');
    return `${days} um ${s.time}`;
  }
  return `jeden Tag um ${s.time}`;
}

// The next start, in the phone's time (the bridge plans in Berlin time; the same for Nisi).
function nextStart(t, now = new Date()) {
  if (!t.enabled) return null;
  const s = t.schedule;
  const [h, mi] = s.time.split(':').map(Number);
  if (s.type === 'once') {
    const [y, m, d] = s.date.split('-').map(Number);
    const at = new Date(y, m - 1, d, h, mi);
    return at > now ? at : null;
  }
  for (let add = 0; add <= 7; add++) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + add, h, mi);
    const wd = ((at.getDay() + 6) % 7) + 1;
    if (s.type === 'weekly' && !s.days.includes(wd)) continue;
    if (at > now) return at;
  }
  return null;
}

function whenText(d) {
  const today = new Date(); const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const same = (a, b) => a.toDateString() === b.toDateString();
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (same(d, today)) return `heute ${time}`;
  if (same(d, tomorrow)) return `morgen ${time}`;
  return `${d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' })} ${time}`;
}

function centsText(usd) { return (Math.round(usd * 1000) / 10).toLocaleString('de-DE') + ' Cent'; }

// The task page talks to Google, which sometimes needs 10–20 seconds to wake up. So: say so,
// show the list from last time meanwhile, and give up after half a minute instead of hanging.
const TASKS_CACHE = 'ace-chat-tasks-cache';
async function bridgeCall(action, payload, { onSlow, timeout = 30000 } = {}) {
  const ctrl = new AbortController();
  const slow = onSlow ? setTimeout(onSlow, 4000) : 0;
  const stop = setTimeout(() => ctrl.abort(), timeout);
  try { return await driveCall(action, payload, ctrl.signal); }
  catch (e) {
    if (e.name === 'AbortError') throw Object.assign(new Error(`Google hat nach ${timeout / 1000} Sekunden nicht geantwortet.`), { timedOut: true });
    throw e;
  } finally { clearTimeout(slow); clearTimeout(stop); }
}

async function openTasks() {
  closeDrawer();
  if (!taskData) { try { taskData = JSON.parse(localStorage.getItem(TASKS_CACHE) || 'null'); } catch { taskData = null; } }
  renderTasks();
  $('#tasks').showModal();
  await loadTasks();
}

async function loadTasks(quiet) {
  const st = $('#tasksStatus');
  const say = (msg, cls, retry) => {
    st.textContent = msg; st.className = 'status-line ' + (cls || '');
    if (retry) { const b = el('button', 'retry', 'Nochmal versuchen'); b.type = 'button'; b.onclick = () => loadTasks(); st.append(' ', b); }
  };
  if (!driveReady()) { say('Erst die Google-Brücke in den Einstellungen verbinden (Tagebuch, Google Drive).', 'bad'); renderTasks(); return; }
  if (!quiet) say(taskData ? 'Wird aktualisiert …' : 'Lade …');
  try {
    const fresh = await bridgeCall('tasks', {}, { onSlow: () => { if (!quiet) say('Google wacht gerade auf, das dauert manchmal 10 bis 20 Sekunden …'); } });
    taskData = { ...fresh, waitingSince: taskData && taskData.waitingSince };
    try { localStorage.setItem(TASKS_CACHE, JSON.stringify({ tasks: fresh.tasks, runs: fresh.runs, setup: fresh.setup })); } catch { /* ignore */ }
    const su = taskData.setup || {};
    if (!su.on) say('Noch nicht eingeschaltet: Im Skript-Editor einmal „einrichten“ ausführen (siehe Anleitung).', 'bad');
    else if (!su.key) say('Im Skript fehlt noch der AUFGABEN_KEY (Skripteigenschaften).', 'bad');
    else say('Eingeschaltet. Google schaut alle 15 Minuten, ob etwas fällig ist.', 'good');
    renderTasks();
    importRuns(taskData.runs);
  } catch (e) {
    if (/Unbekannte Aktion/.test(e.message)) { taskData = null; say('Die Google-Brücke ist noch auf einer älteren Version. Sie braucht ein Update (Anleitung: Version 3).', 'bad'); }
    else if (!quiet) say(e.timedOut ? 'Google antwortet gerade nicht. Unten steht der Stand vom letzten Mal.' : e.message, 'bad', true);
    renderTasks();
  }
  clearTimeout(tasksPoll);
  const running = taskData && (taskData.runs || []).some((r) => r.status === 'running');
  const waiting = taskData && taskData.waitingSince && Date.now() - taskData.waitingSince < 3 * 60 * 1000;
  if ($('#tasks').open && (running || waiting)) tasksPoll = setTimeout(() => loadTasks(true), 8000);
}

function renderTasks() {
  const ul = $('#taskList');
  ul.textContent = '';
  const tasks = (taskData && taskData.tasks) || [];
  if (!tasks.length) ul.append(el('li', 'empty', taskData ? 'Noch keine Aufgabe.' : ''));
  for (const t of tasks) {
    const li = el('li', t.enabled ? '' : 'off');
    const head = el('div', 'task-head');
    head.append(el('strong', null, t.name));
    const sw = el('label', 'switch');
    const box = document.createElement('input'); box.type = 'checkbox'; box.checked = t.enabled;
    box.setAttribute('aria-label', `„${t.name}“ eingeschaltet`);
    box.onchange = async () => {
      box.disabled = true;
      try { await bridgeCall('task_save', { task: { ...t, enabled: box.checked } }); }
      catch (e) { toast(e.message); }
      await loadTasks(true);
    };
    sw.append(box, document.createTextNode(t.enabled ? 'an' : 'aus'));
    head.append(sw);
    li.append(head);
    const next = nextStart(t);
    li.append(el('div', 'sub', `${scheduleText(t.schedule)} · höchstens ${t.budgetCents} Cent` + (next ? ` · nächster Start: ${whenText(next)}` : t.enabled ? '' : ' · ausgeschaltet')));
    const row = el('div', 'btns');
    const edit = el('button', null, 'Bearbeiten'); edit.type = 'button'; edit.onclick = () => openTaskEdit(t);
    const now = el('button', null, 'Jetzt ausführen'); now.type = 'button';
    now.onclick = async () => {
      now.disabled = true;
      try {
        await bridgeCall('task_run', { id: t.id });
        toast('Startet in etwa einer Minute. Den Verlauf findest du danach hier und als Chat.');
        taskData.waitingSince = Date.now();
        clearTimeout(tasksPoll); tasksPoll = setTimeout(() => loadTasks(true), 8000);
      } catch (e) { toast(e.message); now.disabled = false; }
    };
    row.append(edit, now);
    li.append(row);
    ul.append(li);
  }
  const rl = $('#runList');
  rl.textContent = '';
  const runs = (taskData && taskData.runs) || [];
  if (!runs.length) rl.append(el('li', 'empty', taskData ? 'Noch keine Läufe.' : ''));
  for (const r of runs) {
    const li = el('li');
    const b = el('button'); b.type = 'button';
    b.append(el('span', null, '🌙 ' + r.name));
    const d = new Date(r.started);
    const state = r.status === 'running' ? el('span', 'state-running', ' · läuft gerade …')
      : r.status === 'error' ? el('span', 'state-error', ' · abgebrochen: ' + (r.note || 'Fehler'))
      : el('span', null, r.note ? ' · ' + r.note : '');
    const sub = el('small', null, `${d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' })}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}` +
      `${r.manual ? ' (von Hand)' : ''} · ${centsText(r.cost || 0)} · ${r.rounds} Schritt${r.rounds === 1 ? '' : 'e'}` + (r.files && r.files.length ? ` · ${r.files.length} Datei${r.files.length === 1 ? '' : 'en'}` : ''));
    sub.append(state);
    b.append(sub);
    b.onclick = () => openRun(r);
    li.append(b);
    rl.append(li);
  }
}

function openTaskEdit(t) {
  editingTask = t || null;
  const v = t || TASK_DEFAULT;
  const f = $('#taskForm').elements;
  $('#taskEditTitle').textContent = t ? 'Aufgabe bearbeiten' : 'Neue Aufgabe';
  f.name.value = v.name; f.prompt.value = v.prompt;
  f.type.value = v.schedule.type; f.time.value = v.schedule.time;
  const today = new Date();
  f.date.value = v.schedule.date || `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`;
  for (const box of $('#taskForm').querySelectorAll('input[name=day]')) box.checked = (v.schedule.days || []).includes(Number(box.value));
  f.budgetCents.value = v.budgetCents; f.maxSteps.value = v.maxSteps; f.notes.value = String(v.notes);
  f.search.checked = v.tools.search; f.read.checked = v.tools.read; f.web.checked = v.tools.web;
  f.w_nacht.checked = v.write.nacht; f.w_tagebuch.checked = v.write.tagebuch; f.w_geschichten.checked = v.write.geschichten;
  f.enabled.checked = v.enabled;
  $('#btnTaskDelete').hidden = !t;
  $('#taskEditStatus').textContent = '';
  syncScheduleFields();
  $('#taskEdit').showModal();
}

function syncScheduleFields() {
  const type = $('#taskForm').elements.type.value;
  $('#taskDays').hidden = type !== 'weekly';
  $('#taskDateRow').hidden = type !== 'once';
}

function taskFromForm() {
  const f = $('#taskForm').elements;
  return {
    ...(editingTask ? { id: editingTask.id } : {}),
    name: f.name.value.trim(), prompt: f.prompt.value,
    schedule: { type: f.type.value, time: f.time.value, date: f.date.value,
      days: [...$('#taskForm').querySelectorAll('input[name=day]:checked')].map((b) => Number(b.value)) },
    budgetCents: f.budgetCents.value, maxSteps: f.maxSteps.value, notes: f.notes.value,
    tools: { search: f.search.checked, read: f.read.checked, web: f.web.checked },
    write: { nacht: f.w_nacht.checked, tagebuch: f.w_tagebuch.checked, geschichten: f.w_geschichten.checked },
    enabled: f.enabled.checked,
  };
}

$('#taskForm').elements.type.addEventListener('change', syncScheduleFields);
$('#btnTaskNew').onclick = () => openTaskEdit(null);
$('#btnTaskSave').onclick = async () => {
  const st = $('#taskEditStatus');
  const task = taskFromForm();
  if (task.schedule.type === 'once' && task.enabled) {
    const [y, m, d] = (task.schedule.date || '').split('-').map(Number);
    const [h, mi] = (task.schedule.time || '').split(':').map(Number);
    if (new Date(y, m - 1, d, h, mi) <= new Date()) {
      st.textContent = 'Dieser Zeitpunkt ist schon vorbei. Zum Ausprobieren nimm „Jetzt ausführen“.'; st.className = 'status-line bad';
      return;
    }
  }
  const btn = $('#btnTaskSave');
  if (btn.disabled) return;
  btn.disabled = true;
  st.textContent = 'Speichere …'; st.className = 'status-line';
  try {
    await bridgeCall('task_save', { task }, { onSlow: () => { st.textContent = 'Speichere … Google wacht gerade auf, das kann 10 bis 20 Sekunden dauern.'; } });
    $('#taskEdit').close();
    toast('Aufgabe gespeichert');
    await loadTasks(true);
  } catch (e) {
    st.textContent = e.timedOut && !task.id
      ? 'Google hat nicht rechtzeitig geantwortet. Vielleicht ist sie trotzdem gespeichert: Schau erst in der Liste nach, bevor du nochmal speicherst.'
      : e.message;
    st.className = 'status-line bad';
  } finally { btn.disabled = false; }
};
$('#btnTaskDelete').onclick = async () => {
  if (!editingTask) return;
  if (!(await ask(`„${editingTask.name}“ löschen? Die Chats von früheren Läufen bleiben.`, { ok: 'Löschen' }))) return;
  try { await bridgeCall('task_delete', { id: editingTask.id }); $('#taskEdit').close(); await loadTasks(true); }
  catch (e) { $('#taskEditStatus').textContent = e.message; $('#taskEditStatus').className = 'status-line bad'; }
};
$('#tasks').addEventListener('close', () => clearTimeout(tasksPoll));
$('#btnTasks').onclick = openTasks;

// ----- runs become chats -----
function importedRuns() { try { return new Set(JSON.parse(localStorage.getItem(IMPORTED_RUNS) || '[]')); } catch { return new Set(); } }
function markImported(id) {
  const s = importedRuns(); s.add(id);
  try { localStorage.setItem(IMPORTED_RUNS, JSON.stringify([...s].slice(-200))); } catch { /* ignore */ }
}

async function importRuns(runs) {
  if (!runs || !runs.length) return 0;
  const done = importedRuns();
  let n = 0;
  for (const r of runs.slice().reverse()) {
    if (r.status === 'running' || done.has(r.id) || chats.some((c) => c.nightRun === r.id)) continue;
    try {
      const full = await bridgeCall('run_get', { id: r.id });
      const c = runToChat(full, newChat);
      chats.push(c);
      await persist(c);
      markImported(r.id);
      n++;
    } catch { /* next time */ }
  }
  if (n) {
    toast(n === 1 ? 'Neu von Ace: ein Lauf einer Aufgabe (unter Chats)' : `Neu von Ace: ${n} Läufe von Aufgaben (unter Chats)`);
    if (!$('#drawer').hidden) renderChatList();
  }
  return n;
}

async function openRun(r) {
  if (r.status === 'running') { toast('Läuft noch. Gleich nochmal schauen.'); return; }
  let c = chats.find((x) => x.nightRun === r.id);
  if (!c) {
    try { c = runToChat(await bridgeCall('run_get', { id: r.id }), newChat); chats.push(c); await persist(c); markImported(r.id); }
    catch (e) { toast(e.message); return; }
  }
  $('#tasks').close();
  openChat(c);
}

// New runs show up as chats when the app opens or comes back to the front.
async function checkRuns() {
  if (!driveReady() || Date.now() - lastRunCheck < 60 * 1000) return;
  lastRunCheck = Date.now();
  try { const r = await bridgeCall('tasks', {}); await importRuns(r.runs); } catch { /* old bridge, offline or Google asleep */ }
}

// ---------- usage of the OpenRouter key ----------
function usd(n) { return (n || 0).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '\u00a0$'; }

const RESET_DE = { daily: 'täglich', weekly: 'wöchentlich', monthly: 'monatlich' };
function keyLine(d, what) {
  if (d.limit == null) return `${what}: kein eigenes Limit.`;
  const left = d.limit_remaining != null ? d.limit_remaining : d.limit - (d.usage || 0);
  return `${what}: noch ${usd(left)} von ${usd(d.limit)}${d.limit_reset ? ` (${RESET_DE[d.limit_reset] || d.limit_reset})` : ''}`;
}

async function loadUsage() {
  const box = $('#usageInfo');
  const key = ($('#settingsForm').elements.apiKey.value || settings.apiKey || '').trim();
  if (!key) { box.textContent = 'Erst den OpenRouter-Schlüssel eintragen.'; return; }
  box.textContent = 'Frage OpenRouter …';
  const row = (label, value) => box.append(el('span', null, label), el('b', null, value));
  try {
    const res = await fetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: 'Bearer ' + key } });
    if (!res.ok) throw new Error(friendlyError(res.status, await res.text()));
    const d = (await res.json()).data || {};
    box.textContent = '';
    box.append(el('div', 'big', keyLine(d, 'Chats')));
    row('Heute', usd(d.usage_daily));
    row('Diese Woche', usd(d.usage_weekly));
    row('Diesen Monat', usd(d.usage_monthly));
    row('Insgesamt', usd(d.usage));
  } catch (e) {
    box.textContent = /failed to fetch|networkerror|load failed/i.test(e.message) ? 'Keine Verbindung zu OpenRouter.' : e.message;
    return;
  }
  // The tasks (night shifts) run on their own key, which only the bridge knows.
  if (!driveReady()) return;
  const head = el('div', 'big sub', 'Aufgaben: frage die Brücke …');
  box.append(head);
  try {
    const t = await bridgeCall('task_key', {});
    head.textContent = keyLine(t, 'Aufgaben');
    row('Heute', usd(t.usage_daily));
    row('Diesen Monat', usd(t.usage_monthly));
  } catch (e) {
    head.textContent = /Unbekannte Aktion/.test(e.message)
      ? 'Aufgaben: Für ihren Verbrauch braucht die Brücke das Update auf Version 4.'
      : 'Aufgaben: ' + e.message;
  }
}
$('#btnUsage').onclick = loadUsage;

$('#btnToken').onclick = async () => {
  const f = $('#settingsForm').elements;
  if (f.driveToken.value && !(await ask('Es gibt schon einen Schlüssel. Einen neuen erzeugen? Dann musst du ihn auch im Skript ersetzen.', { ok: 'Neu erzeugen' }))) return;
  // Words instead of a random string, so the key can be typed over from phone to laptop.
  const words = ('krake mond tinte welle glas muschel stern wolke anker kompass leuchte nebel regen sonne kiesel koralle ' +
    'qualle robbe moewe hafen segel boje flut ebbe riff sand perle feder kerze lampe faden wolle knopf ' +
    'tasse kanne teller loeffel apfel birne kirsche pflaume zimt honig keks waffel brezel kuchen nudel suppe ' +
    'fuchs dachs igel otter biber eule rabe meise spatz amsel hase reh luchs wolf baer elch ' +
    'birke eiche linde ahorn tanne moos farn efeu klee distel rose tulpe nelke lilie mohn veilchen ' +
    'blitz donner sturm frost schnee eis tau reif hagel wind brise funke glut asche rauch staub ' +
    'zug bahn rad roller kahn floss bruecke turm burg tor mauer pfad weg gasse platz markt ' +
    'buch heft brief karte stift pinsel farbe bild rahmen spiegel fenster tuer dach giebel keller garten').split(' ');
  const r = crypto.getRandomValues(new Uint32Array(6));
  const tok = Array.from(r.slice(0, 5), (n) => words[n % words.length]).join('-') + '-' + (100 + (r[5] % 900));
  f.driveToken.value = tok;
  f.driveToken.type = 'text';
  try { await navigator.clipboard.writeText(tok); toast('Schlüssel erzeugt und kopiert. Jetzt ins Skript einfügen.'); }
  catch { toast('Schlüssel erzeugt. Markier ihn und kopier ihn ins Skript.'); }
};

$('#btnDriveTest').onclick = async () => {
  const f = $('#settingsForm').elements;
  const st = $('#driveStatus');
  const say = (msg, cls) => { st.textContent = msg; st.className = 'status-line ' + (cls || ''); };
  if (!f.driveUrl.value.trim() || !f.driveToken.value.trim()) { say('Bitte zuerst URL und Schlüssel eintragen.', 'bad'); return; }
  say('Teste …');
  try {
    const r = await driveCall('ping', {}, undefined, { url: f.driveUrl.value, token: f.driveToken.value });
    const night = r.tasks ? (r.tasks.on ? ' Aufgaben sind eingeschaltet.' : ' Aufgaben sind noch nicht eingeschaltet.') : '';
    say(`Verbindung klappt: „${r.root}“ gefunden.${night} Jetzt noch speichern.`, 'good');
  } catch (e) {
    say(e.message, 'bad');
  }
};

$('#settings').addEventListener('close', () => { $('#settingsForm').elements.driveToken.type = 'password'; });

function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

$('#btnExport').onclick = async () => {
  const all = await db.all();
  const { apiKey, ...safe } = settings; // the key never goes into a backup file
  const data = { app: 'ace-chat', version: 1, exportedAt: new Date().toISOString(), settings: safe, chats: all };
  download(`ace-chat-sicherung-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data));
  toast(`${all.length} Chats gesichert`);
};

$('#importFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.chats)) throw new Error('Das ist keine Ace-Chat-Sicherung.');
    let n = 0;
    for (const c of data.chats) {
      if (!c || !c.id || !Array.isArray(c.messages)) continue;
      const have = chats.find((x) => x.id === c.id);
      if (have && have.updatedAt >= c.updatedAt) continue;
      await db.put(c);
      if (have) Object.assign(have, c); else chats.push(c);
      n++;
    }
    if (data.settings && data.settings.systemPrompt && !settings.systemPrompt) {
      settings.systemPrompt = data.settings.systemPrompt; saveSettings(settings);
      $('#settingsForm').elements.systemPrompt.value = settings.systemPrompt;
    }
    toast(`${n} Chats geladen`);
    renderChatList();
  } catch (err) {
    toast('Laden fehlgeschlagen: ' + err.message);
  }
};

// ---------- chat menu ----------
$('#chatTitle').onclick = () => {
  if (streaming) return;
  $('#cmTitle').textContent = chat.title;
  $('#chatMenu').showModal();
};
$('#chatMenu').addEventListener('close', async () => {
  const v = $('#chatMenu').returnValue;
  if (v === 'rename') {
    const t = await ask('Neuer Name für diesen Chat:', { input: true, value: chat.title, ok: 'Speichern' });
    if (t && t.trim()) { chat.title = t.trim().slice(0, 80); await persist(chat); $('#chatTitle').textContent = chat.title; }
  } else if (v === 'summary') {
    summarize();
  } else if (v === 'delete') {
    deleteChat(chat);
  }
});

// ---------- composer ----------
function autosize() {
  const t = $('#input');
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, window.innerHeight * 0.4) + 'px';
}
$('#input').addEventListener('input', () => { autosize(); if (chat) saveDraft(chat.id, $('#input').value); });
$('#input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
});
$('#btnSend').onclick = send;
function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('Datei konnte nicht gelesen werden'));
    r.readAsDataURL(file);
  });
}

let mammothP = null;
function loadMammoth() {
  if (window.mammoth) return Promise.resolve(window.mammoth);
  if (!mammothP) {
    mammothP = new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = 'vendor/mammoth.browser.min.js';
      sc.onload = () => resolve(window.mammoth);
      sc.onerror = () => { mammothP = null; reject(new Error('Word-Leser konnte nicht geladen werden')); };
      document.head.append(sc);
    });
  }
  return mammothP;
}

async function attach(file) {
  const name = file.name || 'Datei';
  if (file.type.startsWith('image/')) { pendingImages.push(await shrink(file)); return; }
  if (file.type === 'application/pdf' || /\.pdf$/i.test(name)) {
    if (file.size > 20 * 1024 * 1024) throw new Error(`„${name}“ ist größer als 20 MB.`);
    pendingFiles.push({ kind: 'pdf', name, size: file.size, dataUrl: await readAsDataUrl(file) });
    return;
  }
  if (/\.docx$/i.test(name)) {
    const m = await loadMammoth();
    const r = await m.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    pendingFiles.push({ kind: 'text', name, size: file.size, text: r.value });
    return;
  }
  if (file.type.startsWith('text/') || /\.(txt|md|csv|json)$/i.test(name) || file.type === 'application/json') {
    if (file.size > 2 * 1024 * 1024) throw new Error(`„${name}“ ist zu groß für eine Textdatei (über 2 MB).`);
    pendingFiles.push({ kind: 'text', name, size: file.size, text: await file.text() });
    return;
  }
  throw new Error(`„${name}“: Dieses Format kann Ace nicht lesen. Bilder, PDF, Word und Textdateien gehen.`);
}

async function onPicked(e) {
  for (const f of e.target.files) {
    try { await attach(f); } catch (err) { toast(err.message); }
  }
  e.target.value = '';
  renderThumbs();
}
for (const id of ['imgInput', 'fileInput', 'camInput']) $('#' + id).onchange = onPicked;
$('#btnAttach').onclick = () => $('#attachMenu').showModal();
for (const b of $('#attachMenu').querySelectorAll('[data-pick]')) {
  b.onclick = () => {
    $('#attachMenu').close();
    if (b.dataset.pick) $('#' + b.dataset.pick).click();   // still inside the tap, so the picker may open
  };
}
$('#attachMenu').onclick = (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); };

function syncThink() {
  const b = $('#btnThink');
  b.setAttribute('aria-pressed', settings.thinking ? 'true' : 'false');
  b.title = settings.thinking ? 'Erweitertes Nachdenken: an' : 'Erweitertes Nachdenken: aus';
}
$('#btnThink').onclick = () => {
  settings.thinking = !settings.thinking;
  saveSettings(settings);
  syncThink();
  toast(settings.thinking ? 'Erweitertes Nachdenken an' : 'Erweitertes Nachdenken aus');
};

$('#btnChats').onclick = openDrawer;
$('#scrim').onclick = closeDrawer;
$('#btnSettings').onclick = openSettings;
$('#btnNew').onclick = async () => {
  const empty = chats.find((c) => !c.messages.length);
  const c = empty || newChat();
  if (!empty) { chats.push(c); await persist(c); }
  closeDrawer(); openChat(c);
};

// ---------- full-screen images ----------
// Own pinch, pan and double-tap zoom, so the app itself never stays zoomed after closing.
const lb = { s: 1, x: 0, y: 0 };
const lbPts = new Map();
let lbGesture = null;
let lbTap = null;
let lbLastTap = 0;
let lbCloseTimer = 0;

function lbApply(animate) {
  const img = $('#lightboxImg');
  img.classList.toggle('anim', !!animate);
  img.style.transform = `translate(${lb.x}px, ${lb.y}px) scale(${lb.s})`;
}
function lbClamp() {
  const img = $('#lightboxImg');
  lb.s = Math.min(6, Math.max(1, lb.s));
  const w = img.clientWidth * lb.s, h = img.clientHeight * lb.s;
  const mx = Math.max(0, (w - window.innerWidth) / 2), my = Math.max(0, (h - window.innerHeight) / 2);
  lb.x = Math.min(mx, Math.max(-mx, lb.x));
  lb.y = Math.min(my, Math.max(-my, lb.y));
}
// Zoom to scale s so that the screen point (px, py) stays where it is.
function lbZoomAt(s, px, py, from = { ...lb }) {
  const cx = window.innerWidth / 2, cy = window.innerHeight / 2;
  lb.x = (px - cx) - s * (px - cx - from.x) / from.s;
  lb.y = (py - cy) - s * (py - cy - from.y) / from.s;
  lb.s = s;
}

function openLightbox(src) {
  const box = $('#lightbox');
  Object.assign(lb, { s: 1, x: 0, y: 0 });
  lbPts.clear(); lbGesture = null;
  $('#lightboxImg').src = src;
  lbApply();
  box.showModal();
  try { history.pushState({ lightbox: true }, ''); } catch { /* ignore */ }
}
function closeLightbox(fromBack) {
  const box = $('#lightbox');
  clearTimeout(lbCloseTimer);
  if (!box.open) return;
  box.close();
  if (!fromBack && history.state && history.state.lightbox) history.back();
}

function lbStartGesture() {
  const pts = [...lbPts.values()];
  if (pts.length >= 2) {
    const [a, b] = pts;
    lbGesture = { kind: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, from: { ...lb } };
  } else if (pts.length === 1) {
    lbGesture = { kind: 'pan', px: pts[0].x, py: pts[0].y, from: { ...lb } };
  } else lbGesture = null;
}

const stage = $('#lightbox');
stage.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.lb-bar')) return;
  try { stage.setPointerCapture(e.pointerId); } catch { /* synthetic or already gone */ }
  lbPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  lbTap = lbPts.size === 1 ? { x: e.clientX, y: e.clientY, t: Date.now() } : null;
  lbStartGesture();
});
stage.addEventListener('pointermove', (e) => {
  if (!lbPts.has(e.pointerId) || !lbGesture) return;
  lbPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (lbTap && Math.hypot(e.clientX - lbTap.x, e.clientY - lbTap.y) > 10) lbTap = null;
  const pts = [...lbPts.values()];
  const g = lbGesture;
  if (g.kind === 'pinch' && pts.length >= 2) {
    const [a, b] = pts;
    const s = Math.min(6, Math.max(1, g.from.s * (Math.hypot(a.x - b.x, a.y - b.y) / g.d)));
    const cx = window.innerWidth / 2, cy = window.innerHeight / 2;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    // keep the point that was under the fingers under the (moving) fingers
    lb.x = (mx - cx) - s * (g.mx - cx - g.from.x) / g.from.s;
    lb.y = (my - cy) - s * (g.my - cy - g.from.y) / g.from.s;
    lb.s = s;
  } else if (g.kind === 'pan' && pts.length === 1 && lb.s > 1) {
    lb.x = g.from.x + (pts[0].x - g.px);
    lb.y = g.from.y + (pts[0].y - g.py);
  }
  lbClamp(); lbApply();
});
function lbUp(e) {
  if (!lbPts.has(e.pointerId)) return;
  lbPts.delete(e.pointerId);
  lbStartGesture();   // a pinch that loses one finger continues as a pan
  if (lbPts.size || !lbTap || Date.now() - lbTap.t > 350) return;
  const now = Date.now();
  if (now - lbLastTap < 320) {   // double tap: zoom in there, or back out
    clearTimeout(lbCloseTimer);
    lbLastTap = 0;
    if (lb.s > 1) Object.assign(lb, { s: 1, x: 0, y: 0 }); else lbZoomAt(2.5, e.clientX, e.clientY);
    lbClamp(); lbApply(true);
    return;
  }
  lbLastTap = now;
  if (lb.s === 1) lbCloseTimer = setTimeout(() => closeLightbox(), 330);   // single tap on an unzoomed picture closes
}
stage.addEventListener('pointerup', lbUp);
stage.addEventListener('pointercancel', lbUp);
stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  lbZoomAt(Math.min(6, Math.max(1, lb.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15))), e.clientX, e.clientY);
  lbClamp(); lbApply();
}, { passive: false });

document.addEventListener('click', (e) => {
  const img = e.target.closest('.imgs img, .plots img, .svgfig img, .thumb img');
  if (img && !e.target.closest('#lightbox')) { e.preventDefault(); openLightbox(img.src); }
});
stage.addEventListener('cancel', (e) => { e.preventDefault(); closeLightbox(); });
window.addEventListener('popstate', () => closeLightbox(true));
$('#lbClose').onclick = () => closeLightbox();
$('#lbSave').onclick = async () => {
  const src = $('#lightboxImg').src;
  try {
    const blob = await (await fetch(src)).blob();
    const ext = (blob.type.split('/')[1] || 'png').replace('svg+xml', 'svg').replace('jpeg', 'jpg');
    saveBlob(blob, 'ace-bild.' + ext);
  } catch { toast('Speichern ging nicht'); }
};

// ---------- start ----------
async function start() {
  try { chats = await db.all(); } catch (e) { toast('Speicher nicht verfügbar: ' + e.message); chats = []; }
  if (!chats.length) { const c = newChat(); chats.push(c); await persist(c); }
  let cur = null;
  try { cur = localStorage.getItem(CUR); } catch { /* ignore */ }
  chats.sort((a, b) => b.updatedAt - a.updatedAt);
  for (const c of chats) for (const m of c.messages) if (m.pending) { m.pending = false; if (!m.content) m.error = 'Unterbrochen.'; }
  syncThink();
  openChat(chats.find((c) => c.id === cur) || chats[0]);
  if (!settings.apiKey) openSettings();
  syncPrompt().then(checkRuns);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
start();

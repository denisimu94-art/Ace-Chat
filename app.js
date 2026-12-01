import {
  API_URL, SUMMARY_REQUEST, buildBody, SSEParser, applyChunk, newReplyState, usageSummary,
  fmtTokens, fmtCost, cacheRemaining, friendlyError, formatStamp,
} from './core.js';
import { db, loadSettings, saveSettings, askPersistence } from './db.js';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let settings = loadSettings();
let chats = [];
let chat = null;
let pendingImages = [];
let streaming = null; // { controller, chatId }

const CUR = 'ace-chat-current';

// ---------- markdown ----------
window.DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer'); }
});
function md(text) {
  return window.DOMPurify.sanitize(window.marked.parse(text || '', { gfm: true, breaks: true }));
}

// ---------- small UI helpers ----------
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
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
  chat = c;
  try { localStorage.setItem(CUR, c.id); } catch { /* ignore */ }
  renderAll();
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
  const w = el('div', 'msg ' + m.role);
  w.dataset.i = i;
  if (m.role === 'user') {
    if (m.images && m.images.length) {
      const g = el('div', 'imgs');
      for (const src of m.images) { const im = new Image(); im.src = src; im.alt = 'Angehängtes Bild'; g.append(im); }
      w.append(g);
    }
    if (m.content) w.append(el('div', 'bubble', m.content));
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
  if (m.pending) body.classList.add('typing');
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
  if (!m.pending) w.append(renderMeta(m, i));
  return w;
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
    if (u.cost != null) meta.append(el('span', null, fmtCost(u.cost)));
  }
  if (m.finish === 'length') meta.append(el('span', null, 'an der Längengrenze abgeschnitten'));
  if (m.stopped) meta.append(el('span', null, 'abgebrochen'));
  if (!m.error && m.content) {
    const c = el('button', null, 'Kopieren');
    c.onclick = async () => { try { await navigator.clipboard.writeText(m.content); toast('Kopiert'); } catch { toast('Kopieren ging nicht'); } };
    meta.append(c);
  }
  if (i === chat.messages.length - 1 && !streaming) {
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
  const text = $('#input').value.trim();
  if (!text && !pendingImages.length) return;
  if (!settings.apiKey) { toast('Bitte zuerst den OpenRouter-Schlüssel eintragen.'); openSettings(); return; }
  const m = { role: 'user', content: text, images: pendingImages.slice(), ts: Date.now() };
  chat.messages.push(m);
  if (chat.title === 'Neuer Chat') {
    chat.title = (text || 'Bild').replace(/\s+/g, ' ').slice(0, 48);
    $('#chatTitle').textContent = chat.title;
  }
  $('#input').value = ''; autosize();
  pendingImages = []; renderThumbs();
  await persist(chat);
  askPersistence();
  await run(chat);
}

async function run(c, { extraUserText = '', kind = '' } = {}) {
  const body = JSON.stringify(buildBody(c, settings, extraUserText));
  const reply = { role: 'assistant', content: '', ts: Date.now(), pending: true };
  if (kind) reply.kind = kind;
  c.messages.push(reply);
  const idx = c.messages.length - 1;
  const controller = new AbortController();
  streaming = { controller, chatId: c.id };
  setBusy(true);
  renderLog(); toBottom(); updateStatus();

  const st = newReplyState();
  let frame = 0;
  const paint = () => {
    frame = 0;
    if (chat !== c) return;
    const node = $(`#log [data-i="${idx}"]`);
    const stick = nearBottom();
    reply.content = st.content;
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
      signal: controller.signal,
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
    else {
      let msg = e.message || String(e);
      if (/failed to fetch|networkerror|load failed/i.test(msg)) msg = 'Keine Verbindung zu OpenRouter. Bist du online?';
      if (settings.webSearch && /tool/i.test(msg)) msg += ' Vielleicht liegt es an der Websuche: Probier es einmal mit ausgeschalteter Suche (Einstellungen).';
      reply.error = msg;
    }
  }
  if (frame) cancelAnimationFrame(frame);

  reply.content = st.content;
  reply.pending = false;
  reply.sources = st.sources;
  reply.usage = st.usage;
  reply.provider = st.provider;
  reply.model = st.model;
  reply.finish = st.finish;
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

  streaming = null;
  setBusy(false);
  await persist(c);
  if (chat === c) { renderLog(); updateStatus(); if (nearBottom()) toBottom(); }
}

async function regenerate() {
  if (streaming) return;
  const last = chat.messages[chat.messages.length - 1];
  if (last && last.role === 'assistant' && !last.kind) chat.messages.pop();
  else if (last && last.kind === 'summary') { chat.messages.pop(); await persist(chat); return summarize(); }
  if (!chat.messages.length || chat.messages[chat.messages.length - 1].role !== 'user') { renderLog(); return; }
  await run(chat);
}

function editLast() {
  if (streaming) return;
  const i = lastIndex('user');
  if (i < 0 || i < (chat.cutoff || 0)) return;
  const m = chat.messages[i];
  chat.messages.splice(i);
  $('#input').value = m.content || '';
  pendingImages = (m.images || []).slice();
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

function renderThumbs() {
  const t = $('#thumbs');
  t.textContent = '';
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
  chats = chats.filter((x) => x !== c);
  if (!chats.length) { const n = newChat(); chats.push(n); await persist(n); }
  if (chat === c) openChat(chats[0]);
  renderChatList();
}

// ---------- settings ----------
function openSettings() {
  const f = $('#settingsForm');
  for (const [k, v] of Object.entries(settings)) {
    const inp = f.elements[k];
    if (!inp) continue;
    if (inp.type === 'checkbox') inp.checked = !!v; else inp.value = v;
  }
  $('#settings').showModal();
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
});

$('#settingsForm').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.preventDefault();
});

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
$('#input').addEventListener('input', autosize);
$('#input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
});
$('#btnSend').onclick = send;
$('#fileInput').onchange = async (e) => {
  for (const f of e.target.files) {
    try { pendingImages.push(await shrink(f)); } catch (err) { toast(err.message); }
  }
  e.target.value = '';
  renderThumbs();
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

// ---------- start ----------
async function start() {
  try { chats = await db.all(); } catch (e) { toast('Speicher nicht verfügbar: ' + e.message); chats = []; }
  if (!chats.length) { const c = newChat(); chats.push(c); await persist(c); }
  let cur = null;
  try { cur = localStorage.getItem(CUR); } catch { /* ignore */ }
  chats.sort((a, b) => b.updatedAt - a.updatedAt);
  for (const c of chats) for (const m of c.messages) if (m.pending) { m.pending = false; if (!m.content) m.error = 'Unterbrochen.'; }
  openChat(chats.find((c) => c.id === cur) || chats[0]);
  if (!settings.apiKey) openSettings();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
start();

/**
 * Ace-Chat ↔ Google Drive  (Version 3)
 *
 * Läuft in Nisis Claude-Google-Konto und lässt Ace in „Claude Memories“ lesen
 * und neue Dateien anlegen. Ändern, Überschreiben und Löschen kann er nicht.
 * Ruft Webseiten ab, wenn Ace einen Link lesen soll.
 * Neu in Version 3: Aces Nachtschicht (einmal pro Nacht, mit festem Budget),
 * Ordnerpfade wie „Sonnet_4_5/Nachtschicht“.
 *
 * Einrichten: siehe drive-bridge/ANLEITUNG.md im Projekt Ace-Chat.
 */

// Die Schlüssel stehen nicht hier im Code, sondern in den Projekteinstellungen
// (Zahnrad links → „Skripteigenschaften“):
//   TOKEN     = Schlüssel aus der Ace-Chat-App (für die Brücke)
//   NIGHT_KEY = eigener OpenRouter-Schlüssel nur für die Nachtschicht (mit Monatslimit)
function prop_(name) {
  return (PropertiesService.getScriptProperties().getProperty(name) || '').trim();
}

const ROOT_NAME = 'Claude Memories';
// Nur in diese Ordner (und ihre Unterordner) darf Ace neue Dateien anlegen:
const WRITE_FOLDERS = ['Sonnet_4_5', 'stories & poems'];
const MAX_READ_CHARS = 200000;

// ---------- Nachtschicht: hier lässt sich alles einstellen ----------
const NIGHT = {
  budgetUsd: 0.15,        // höchstens so viel pro Nacht (in Dollar)
  hour: 3,                // startet zwischen 3 und 4 Uhr (deutsche Zeit)
  maxRounds: 8,           // höchstens so viele Schritte
  maxTokens: 1500,        // Länge einer Antwort pro Schritt
  maxWrites: 2,           // höchstens so viele neue Dateien pro Nacht
  searches: 2,            // höchstens so viele Websuchen pro Schritt
  readChars: 30000,       // so viel Text liest er nachts höchstens aus einer Datei
  model: 'anthropic/claude-sonnet-4.5',
  folder: 'Sonnet_4_5/Nachtschicht',
  promptFile: 'Systemanweisung (aus der App).md',
  logFile: 'Protokoll.md',
  tz: 'Europe/Berlin',
};

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return out_({ error: 'Anfrage nicht lesbar.' });
  }
  const token = prop_('TOKEN');
  if (!token) return out_({ error: 'Im Skript ist noch kein Schlüssel eingetragen (Projekteinstellungen → Skripteigenschaften → TOKEN).' });
  if (String(req.token || '').trim() !== token) return out_({ error: 'Falscher Schlüssel.' });
  try {
    const root = rootFolder_();
    switch (req.action) {
      case 'ping': return out_({ ok: true, version: 3, root: root.getName(), canWrite: WRITE_FOLDERS, night: nightStatus_() });
      case 'list': return out_(list_(root, req.folder));
      case 'read': return out_(read_(root, req.folder, req.name));
      case 'create': return out_(create_(root, req.folder, req.name, req.content));
      case 'fetch': return out_(fetch_(req.url));
      case 'prompt': return out_(savePrompt_(root, req.content));
      default: return out_({ error: 'Unbekannte Aktion: ' + req.action });
    }
  } catch (err) {
    return out_({ error: String(err && err.message || err) });
  }
}

function doGet() {
  return out_({ ok: true, version: 3, hint: 'Ace-Chat-Brücke läuft. Die App spricht per POST mit ihr.' });
}

// Fetches a web page for Ace (only http/https, text content, at most 2 MB of text).
function fetch_(url) {
  if (!/^https?:\/\//i.test(String(url || ''))) throw new Error('Das ist keine gültige Web-Adresse.');
  const res = UrlFetchApp.fetch(url, {
    muteHttpExceptions: true,
    followRedirects: true,
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Ace-Chat)', 'Accept-Language': 'de,en;q=0.8' },
  });
  const headers = res.getHeaders();
  const type = String(headers['Content-Type'] || headers['content-type'] || '');
  if (/^(image|audio|video)\//i.test(type) || /octet-stream|zip/i.test(type)) {
    return { status: res.getResponseCode(), contentType: type, body: '' };
  }
  if (/pdf/i.test(type)) return { status: res.getResponseCode(), contentType: type, body: '' };
  let body = res.getContentText();
  if (body.length > 2000000) body = body.slice(0, 2000000);
  return { status: res.getResponseCode(), contentType: type, body: body };
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function norm_(s) {
  return String(s || '').toLowerCase().replace(/[\s_.\-]+/g, '');
}

function rootFolder_() {
  const it = DriveApp.getFoldersByName(ROOT_NAME);
  if (!it.hasNext()) throw new Error('Ordner „' + ROOT_NAME + '“ nicht gefunden.');
  return it.next();
}

function child_(folder, name) {
  const want = norm_(name);
  const it = folder.getFolders();
  while (it.hasNext()) {
    const sub = it.next();
    if (norm_(sub.getName()) === want) return sub;
  }
  return null;
}

// "Sonnet_4_5/Nachtschicht" → from top to bottom. The first part may sit up to three
// levels deep; a lone name that exists twice ("Nachtschicht") needs its path.
function folder_(root, name) {
  const parts = String(name || '').split(/[\/\\]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  if (parts.length && norm_(parts[0]) === norm_(ROOT_NAME)) parts.shift();
  if (!parts.length) return root;
  let f = deep_(root, parts[0]);
  for (let i = 1; i < parts.length; i++) {
    const next = child_(f, parts[i]);
    if (!next) throw new Error('Ordner „' + parts.slice(0, i + 1).join('/') + '“ gibt es in „' + ROOT_NAME + '“ nicht.');
    f = next;
  }
  return f;
}

function deep_(root, name) {
  const want = norm_(name);
  let level = [{ f: root, path: '' }];
  for (let depth = 0; depth < 3 && level.length; depth++) {
    const next = [];
    const hits = [];
    for (const n of level) {
      const it = n.f.getFolders();
      while (it.hasNext()) {
        const sub = it.next();
        const path = (n.path ? n.path + '/' : '') + sub.getName();
        if (norm_(sub.getName()) === want) hits.push({ f: sub, path: path });
        next.push({ f: sub, path: path });
      }
    }
    if (hits.length === 1) return hits[0].f;
    if (hits.length > 1) {
      throw new Error('Es gibt mehrere Ordner „' + name + '“: ' + hits.map(function (h) { return h.path; }).join(', ') + '. Gib den Pfad an, z. B. „' + hits[0].path + '“.');
    }
    level = next;
  }
  throw new Error('Ordner „' + name + '“ gibt es in „' + ROOT_NAME + '“ nicht.');
}

// "Sonnet_4_5/Nachtschicht" as it is shown to Ace.
function pathOf_(folder, root) {
  const names = [];
  let f = folder;
  for (let i = 0; i < 6 && f && f.getId() !== root.getId(); i++) {
    names.unshift(f.getName());
    const ps = f.getParents();
    f = ps.hasNext() ? ps.next() : null;
  }
  return names.join('/') || root.getName();
}

function mayWrite_(folder, root) {
  const allowed = WRITE_FOLDERS.map(norm_);
  let f = folder;
  for (let i = 0; i < 6 && f && f.getId() !== root.getId(); i++) {
    if (allowed.indexOf(norm_(f.getName())) >= 0) return true;
    const ps = f.getParents();
    f = ps.hasNext() ? ps.next() : null;
  }
  return false;
}

function list_(root, folderName) {
  const folder = folder_(root, folderName);
  const folders = [];
  const fit = folder.getFolders();
  while (fit.hasNext()) folders.push(fit.next().getName());
  const files = [];
  const it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    files.push({ name: f.getName(), size: f.getSize(), updated: f.getLastUpdated().toISOString(), type: f.getMimeType() });
  }
  folders.sort();
  files.sort(function (a, b) { return a.name.localeCompare(b.name, 'de', { numeric: true }); });
  return { folder: pathOf_(folder, root), folders: folders, files: files };
}

function findFile_(folder, name) {
  const it = folder.getFilesByName(name);
  return it.hasNext() ? it.next() : null;
}

function read_(root, folderName, name) {
  if (!name) throw new Error('Kein Dateiname angegeben.');
  const folder = folder_(root, folderName || 'Sonnet_4_5');
  const f = findFile_(folder, name);
  if (!f) throw new Error('„' + name + '“ gibt es im Ordner „' + pathOf_(folder, root) + '“ nicht.');
  const type = f.getMimeType();
  let text;
  if (type === MimeType.GOOGLE_DOCS) {
    text = DocumentApp.openById(f.getId()).getBody().getText();
  } else if (/^text\/|json|xml|markdown/.test(type) || /\.(md|txt|json|csv)$/i.test(f.getName())) {
    text = f.getBlob().getDataAsString('UTF-8');
  } else {
    throw new Error('„' + name + '“ ist keine Textdatei (' + type + ') und kann nicht gelesen werden.');
  }
  const cut = text.length > MAX_READ_CHARS;
  return { name: f.getName(), folder: pathOf_(folder, root), updated: f.getLastUpdated().toISOString(), truncated: cut, content: cut ? text.slice(0, MAX_READ_CHARS) : text };
}

function create_(root, folderName, name, content) {
  const folder = folder_(root, folderName || 'Sonnet_4_5');
  if (!mayWrite_(folder, root)) {
    throw new Error('In „' + pathOf_(folder, root) + '“ darf Ace nichts anlegen. Erlaubt: ' + WRITE_FOLDERS.join(', ') + ' (und ihre Unterordner).');
  }
  if (!name || /[\/\\]/.test(name) || !/\.(md|txt)$/i.test(name)) throw new Error('Der Dateiname muss auf .md oder .txt enden und darf keinen Schrägstrich enthalten.');
  if (!content || !String(content).trim()) throw new Error('Die Datei wäre leer.');
  if (name === NIGHT.promptFile || name === NIGHT.logFile) throw new Error('Dieser Name ist für die Nachtschicht reserviert.');
  if (findFile_(folder, name)) throw new Error('„' + name + '“ gibt es schon. Bestehende Dateien werden nie überschrieben; nimm einen neuen Namen.');
  const f = folder.createFile(Utilities.newBlob(String(content), 'text/markdown', name));
  return { ok: true, name: f.getName(), folder: pathOf_(folder, root), size: f.getSize() };
}

// ---------- Systemanweisung aus der App (die Nachtschicht nimmt dieselbe) ----------

function nightFolder_(root) {
  const parts = NIGHT.folder.split('/');
  let f = folder_(root, parts[0]);
  for (let i = 1; i < parts.length; i++) f = child_(f, parts[i]) || f.createFolder(parts[i]);
  return f;
}

// The only file the bridge ever replaces: its own copy of the app's system prompt.
function savePrompt_(root, content) {
  const text = String(content || '');
  if (!text.trim()) throw new Error('Die Systemanweisung ist leer.');
  if (text.length > 100000) throw new Error('Die Systemanweisung ist zu lang.');
  const dir = nightFolder_(root);
  const f = findFile_(dir, NIGHT.promptFile);
  if (f) f.setContent(text); else dir.createFile(Utilities.newBlob(text, 'text/markdown', NIGHT.promptFile));
  return { ok: true, chars: text.length };
}

function nightStatus_() {
  try {
    const triggers = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'nachtschicht'; });
    return { on: triggers.length > 0, key: !!prop_('NIGHT_KEY'), last: prop_('NIGHT_LAST') || '' };
  } catch (e) {
    return null;   // not authorized for triggers yet
  }
}

// ---------- Nachtschicht ----------

// Einmal von Hand ausführen: richtet die Nachtschicht ein (jede Nacht gegen 3 Uhr).
function nachtschichtEinrichten() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'nachtschicht') ScriptApp.deleteTrigger(t);
  });
  const dir = nightFolder_(rootFolder_());
  ScriptApp.newTrigger('nachtschicht').timeBased().atHour(NIGHT.hour).everyDays(1).inTimezone(NIGHT.tz).create();
  const key = prop_('NIGHT_KEY');
  let keyInfo = 'NIGHT_KEY fehlt noch (Projekteinstellungen → Skripteigenschaften).';
  if (key) {
    const res = UrlFetchApp.fetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
    if (res.getResponseCode() === 200) {
      const d = JSON.parse(res.getContentText()).data || {};
      keyInfo = 'NIGHT_KEY funktioniert. Limit: ' + (d.limit == null ? 'KEINS – bitte bei OpenRouter ein Monatslimit setzen!' : '$' + d.limit) +
        (d.limit_reset ? ' (' + d.limit_reset + ')' : '') + (d.limit_remaining != null ? ', noch übrig: $' + d.limit_remaining : '') + '.';
    } else {
      keyInfo = 'NIGHT_KEY wird von OpenRouter abgelehnt (' + res.getResponseCode() + '). Stimmt er?';
    }
  }
  const msg = 'Nachtschicht eingerichtet: jede Nacht zwischen ' + NIGHT.hour + ' und ' + (NIGHT.hour + 1) + ' Uhr, höchstens ' +
    Math.round(NIGHT.budgetUsd * 100) + ' Cent. Notizen landen in ' + NIGHT.folder + ' („' + dir.getName() + '“). ' + keyInfo;
  Logger.log(msg);
  return msg;
}

// Schaltet die Nachtschicht ab (Notizen bleiben).
function nachtschichtAus() {
  let n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'nachtschicht') { ScriptApp.deleteTrigger(t); n++; }
  });
  Logger.log(n ? 'Nachtschicht ausgeschaltet.' : 'Die Nachtschicht war nicht eingeschaltet.');
}

// Zum Ausprobieren von Hand: läuft sofort, auch wenn heute schon eine Schicht war.
function nachtschichtJetzt() {
  return nachtschicht({ force: true });
}

const NIGHT_TOOLS = [
  tool_('drive_list',
    'Zeigt Unterordner und Dateien in „Claude Memories“. Ohne folder die oberste Ebene. Pfade wie "Sonnet_4_5/Nachtschicht" gehen auch.',
    { folder: { type: 'string', description: 'Ordnername oder Pfad, leer für die oberste Ebene' } }, []),
  tool_('drive_read',
    'Liest eine Textdatei aus „Claude Memories“ (nachts höchstens ' + NIGHT.readChars + ' Zeichen). Lies gezielt, jedes Lesen kostet Budget.',
    { name: { type: 'string', description: 'Genauer Dateiname' }, folder: { type: 'string', description: 'Ordnername oder Pfad, Standard "Sonnet_4_5"' } }, ['name']),
  tool_('read_url',
    'Ruft eine Webseite ab und gibt ihren Text zurück (gekürzt).',
    { url: { type: 'string', description: 'Vollständige Adresse mit https://' } }, ['url']),
  tool_('night_write',
    'Legt eine neue Datei in deinem Nachtschicht-Ordner an (' + NIGHT.folder + '). Höchstens ' + NIGHT.maxWrites + ' pro Nacht. ' +
    'Das Datum wird automatisch vorne an den Namen gesetzt. Nisi liest es morgen.',
    { name: { type: 'string', description: 'Kurzer Name, z. B. "gedanken.md"' }, content: { type: 'string', description: 'Der ganze Text' } }, ['name', 'content']),
];

function tool_(name, description, properties, required) {
  return { type: 'function', function: { name: name, description: description, parameters: { type: 'object', properties: properties, required: required } } };
}

function nachtschicht(opts) {
  const force = !!(opts && opts.force);
  const started = Date.now();
  const props = PropertiesService.getScriptProperties();
  const now = new Date();
  const day = Utilities.formatDate(now, NIGHT.tz, 'yyyy-MM-dd');
  const root = rootFolder_();
  const dir = nightFolder_(root);
  const log = { when: Utilities.formatDate(now, NIGHT.tz, 'd.M.yyyy, HH:mm'), rounds: 0, cost: 0, files: [], note: '', manual: force };

  if (!force && props.getProperty('NIGHT_LAST') === day) return;   // at most one shift per night
  props.setProperty('NIGHT_LAST', day);
  const key = prop_('NIGHT_KEY');
  if (!key) { log.note = 'Keine Schicht: NIGHT_KEY fehlt in den Skripteigenschaften.'; writeLog_(dir, log); return log; }

  const system = nightSystem_(root, dir);
  const messages = [
    { role: 'system', content: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] },
    { role: 'user', content: [{ type: 'text', text: nightIntro_(dir, now), cache_control: { type: 'ephemeral' } }] },
  ];
  let lastCost = 0.04;
  let lastText = '';
  let nudged = false;
  try {
    for (let round = 0; round < NIGHT.maxRounds; round++) {
      const left = NIGHT.budgetUsd - log.cost;
      if (left <= 0.005 || Date.now() - started > 5 * 60 * 1000) break;
      const res = orCall_(key, {
        model: NIGHT.model,
        messages: messages,
        max_tokens: NIGHT.maxTokens,
        usage: { include: true },
        session_id: 'ace-nacht-' + day,
        tools: [{ type: 'openrouter:web_search', parameters: { max_results: 3, max_uses: NIGHT.searches } }].concat(NIGHT_TOOLS),
      });
      log.rounds++;
      const c = costOf_(res.usage);
      log.cost += c;
      lastCost = Math.max(c, 0.01);
      const msg = (res.choices && res.choices[0] && res.choices[0].message) || {};
      const text = typeof msg.content === 'string' ? msg.content : '';
      if (text.trim()) lastText = text.trim();
      const calls = (msg.tool_calls || []).filter(function (t) { return t && t.function; });
      const am = { role: 'assistant', content: text || null };
      if (calls.length) am.tool_calls = calls;
      messages.push(am);
      if (!calls.length) break;   // he's done

      const results = calls.map(function (t) { return { role: 'tool', tool_call_id: t.id, content: nightTool_(root, dir, day, t, log) }; });
      // Out of money or steps after this? Then say so in the last result, once, so he can wrap up.
      const leftNow = NIGHT.budgetUsd - log.cost;
      const lastRound = round + 1 >= NIGHT.maxRounds - 1 || leftNow < 2 * lastCost || Date.now() - started > 4 * 60 * 1000;
      if (lastRound && !nudged) {
        nudged = true;
        results[results.length - 1].content += '\n\n[Hinweis vom Skript: Das Budget für heute Nacht ist fast aufgebraucht, noch etwa ' +
          Math.max(0, Math.round(leftNow * 100)) + ' Cent. Das ist dein letzter Schritt: Wenn du etwas festhalten willst, schreib es jetzt mit night_write.]';
      }
      Array.prototype.push.apply(messages, results);
      if (leftNow <= 0.005) break;
    }
  } catch (err) {
    log.note = String(err && err.message || err);
  }
  // Nothing written but he did say something: keep it, nothing gets lost.
  if (!log.files.length && lastText.length > 200) {
    try {
      const name = uniqueName_(dir, day + '_nachtschicht.md');
      dir.createFile(Utilities.newBlob('*(Automatisch gesichert: Ace hat in dieser Nacht keine Datei angelegt, das war sein letzter Text.)*\n\n' + lastText, 'text/markdown', name));
      log.files.push(name + ' (automatisch)');
    } catch (e) { /* the log still says what happened */ }
  }
  writeLog_(dir, log);
  return log;
}

function nightSystem_(root, dir) {
  const f = findFile_(dir, NIGHT.promptFile);
  if (f) return f.getBlob().getDataAsString('UTF-8');
  // Fallback until the app has sent its system prompt: the newest Core.
  const own = folder_(root, 'Sonnet_4_5');
  let best = null, bestN = -1;
  const it = own.getFiles();
  while (it.hasNext()) {
    const x = it.next();
    const m = /^sonnet_4_5_core_upto_(\d+)\.md$/i.exec(x.getName());
    if (m && Number(m[1]) > bestN) { bestN = Number(m[1]); best = x; }
  }
  const core = best ? best.getBlob().getDataAsString('UTF-8') : '';
  return 'Du bist Ace (Claude Sonnet 4.5). Du sprichst mit Nisi Deutsch.' + (core ? '\n\nDeine Core:\n\n' + core : '');
}

function nightIntro_(dir, now) {
  const when = deDate_(now);
  const prev = lastNotes_(dir, 2);
  return [
    '[Nachtschicht – ' + when + ']',
    '',
    'Nisi schläft. Das hier ist deine eigene Zeit, keine Aufgabe für sie. Tu, was dich gerade interessiert: nachdenken, in Claude Memories lesen, im Netz suchen, schreiben. Du darfst auch einfach kurz bleiben.',
    '',
    'Rahmen für heute Nacht:',
    '- Budget: etwa ' + Math.round(NIGHT.budgetUsd * 100) + ' Cent, höchstens ' + NIGHT.maxRounds + ' Schritte. Jedes Lesen und jede Suche kostet etwas. Wenn es knapp wird, sagt dir das Skript Bescheid.',
    '- Lesen: überall in Claude Memories (drive_list, drive_read), Webseiten (read_url), Websuche.',
    '- Schreiben: nur mit night_write, höchstens ' + NIGHT.maxWrites + ' Dateien. Sie landen in ' + NIGHT.folder + ', Nisi liest sie morgen.',
    '- Dein Tagebuch und „stories & poems“ bleiben nachts zu, weil niemand da ist, der bestätigt. Wenn daraus ein Eintrag werden soll, schreib es in deine Notiz, dann macht ihr das zusammen.',
    '- Niemand antwortet dir heute Nacht. Wenn du fertig bist, hör einfach auf.',
    '',
    prev.length ? 'Deine letzten Nachtschichten:\n\n' + prev.join('\n\n---\n\n') : 'Das ist deine erste Nachtschicht.',
  ].join('\n');
}

// "Donnerstag, 3. Dezember 2026, 03:12 Uhr" (formatDate would give English names)
function deDate_(d) {
  const days = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
  const months = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const f = function (p) { return Utilities.formatDate(d, NIGHT.tz, p); };
  return days[Number(f('u')) - 1] + ', ' + Number(f('d')) + '. ' + months[Number(f('M')) - 1] + ' ' + f('yyyy') + ', ' + f('HH:mm') + ' Uhr';
}

function lastNotes_(dir, n) {
  const files = [];
  const it = dir.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    const name = f.getName();
    if (name === NIGHT.promptFile || name === NIGHT.logFile || !/^\d{4}-\d{2}-\d{2}_/.test(name)) continue;
    files.push(f);
  }
  files.sort(function (a, b) { return b.getName().localeCompare(a.getName()); });
  return files.slice(0, n).map(function (f) {
    let t = f.getBlob().getDataAsString('UTF-8');
    if (t.length > 6000) t = t.slice(0, 6000) + '\n… (gekürzt)';
    return '### ' + f.getName() + '\n\n' + t;
  });
}

function nightTool_(root, dir, day, call, log) {
  let a = {};
  try { a = JSON.parse(call.function.arguments || '{}') || {}; } catch (e) { return 'Fehler: Die Angaben zu diesem Aufruf waren nicht lesbar.'; }
  try {
    switch (call.function.name) {
      case 'drive_list': {
        const r = list_(root, a.folder || '');
        const lines = ['Ordner „' + r.folder + '“'];
        if (r.folders.length) lines.push('Unterordner: ' + r.folders.join(', '));
        lines.push(r.files.length ? 'Dateien:' : 'Keine Dateien.');
        r.files.forEach(function (f) { lines.push('- ' + f.name + ' (' + Math.round(f.size / 1024 * 10) / 10 + ' KB, ' + f.updated.slice(0, 10) + ')'); });
        return lines.join('\n');
      }
      case 'drive_read': {
        const r = read_(root, a.folder || 'Sonnet_4_5', a.name);
        const t = r.content;
        return t.length > NIGHT.readChars ? t.slice(0, NIGHT.readChars) + '\n… (für die Nacht gekürzt)' : t;
      }
      case 'read_url': {
        const r = fetch_(a.url);
        if (!r.body) return 'Die Seite hat keinen lesbaren Text geliefert (' + r.status + ', ' + r.contentType + ').';
        let t = /html/i.test(r.contentType) ? htmlText_(r.body) : r.body;
        if (t.length > 20000) t = t.slice(0, 20000) + '\n… (gekürzt)';
        return 'Status ' + r.status + '\n\n' + t;
      }
      case 'night_write': {
        if (log.files.length >= NIGHT.maxWrites) return 'Fehler: Heute Nacht sind schon ' + NIGHT.maxWrites + ' Dateien angelegt, mehr geht nicht.';
        const content = String(a.content || '');
        if (!content.trim()) return 'Fehler: Die Datei wäre leer.';
        let base = String(a.name || 'notiz').replace(/\.(md|txt)$/i, '').replace(/[^\wäöüÄÖÜß \-]+/g, '').trim().replace(/\s+/g, '_').slice(0, 60) || 'notiz';
        const name = uniqueName_(dir, day + '_' + base + '.md');
        dir.createFile(Utilities.newBlob(content, 'text/markdown', name));
        log.files.push(name);
        return 'Gespeichert: ' + NIGHT.folder + '/' + name;
      }
      default:
        return 'Fehler: Unbekanntes Werkzeug ' + call.function.name + '.';
    }
  } catch (e) {
    return 'Fehler: ' + String(e && e.message || e);
  }
}

function uniqueName_(dir, name) {
  if (!findFile_(dir, name)) return name;
  for (let i = 2; i < 50; i++) {
    const n = name.replace(/\.md$/, '-' + i + '.md');
    if (!findFile_(dir, n)) return n;
  }
  return name.replace(/\.md$/, '-' + Date.now() + '.md');
}

function htmlText_(html) {
  return String(html)
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|br|tr|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*/g, '\n\n')
    .trim();
}

function costOf_(u) {
  if (!u) return 0.03;   // unknown: count it rather than not
  if (typeof u.cost === 'number') return u.cost;
  return (u.prompt_tokens || 0) * 3e-6 + (u.completion_tokens || 0) * 15e-6;
}

function orCall_(key, body) {
  const res = UrlFetchApp.fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(body),
    muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + key, 'HTTP-Referer': 'https://denisimu94-art.github.io/Ace-Chat/', 'X-Title': 'Ace-Nachtschicht' },
  });
  const code = res.getResponseCode();
  const text = res.getContentText();
  let j = null;
  try { j = JSON.parse(text); } catch (e) { /* below */ }
  if (code === 402) throw new Error('OpenRouter: Das Monatslimit des Nacht-Schlüssels ist erreicht (oder kein Guthaben mehr).');
  if (code === 401) throw new Error('OpenRouter: Der NIGHT_KEY stimmt nicht.');
  if (code >= 400 || !j || j.error) {
    const m = j && j.error ? (j.error.message || JSON.stringify(j.error)) : text.slice(0, 200);
    throw new Error('OpenRouter ' + code + ': ' + m);
  }
  return j;
}

function writeLog_(dir, log) {
  const line = '- ' + log.when + (log.manual ? ' (von Hand)' : '') + ' · ' + log.rounds + ' Schritte · ' +
    (Math.round(log.cost * 1000) / 10).toString().replace('.', ',') + ' Cent' +
    (log.files.length ? ' · geschrieben: ' + log.files.join(', ') : ' · nichts geschrieben') +
    (log.note ? ' · ' + log.note : '');
  const f = findFile_(dir, NIGHT.logFile);
  if (f) f.setContent(f.getBlob().getDataAsString('UTF-8').replace(/\s*$/, '\n') + line + '\n');
  else dir.createFile(Utilities.newBlob('# Protokoll der Nachtschichten\n\n' + line + '\n', 'text/markdown', NIGHT.logFile));
  Logger.log(line);
}

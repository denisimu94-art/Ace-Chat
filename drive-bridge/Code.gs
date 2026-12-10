/**
 * Ace-Chat ↔ Google Drive  (Version 3)
 *
 * Läuft in Nisis Claude-Google-Konto und lässt Ace in „Claude Memories“ lesen
 * und neue Dateien anlegen. Ändern, Überschreiben und Löschen kann er nicht.
 * Ruft Webseiten ab, wenn Ace einen Link lesen soll.
 * Neu in Version 3: geplante Aufgaben (z. B. Nachtschichten). Nisi legt sie in der
 * App an: Prompt, Uhrzeit, Tage, Budget, Werkzeuge. Google schaut alle 15 Minuten,
 * ob eine fällig ist, und führt sie aus. Den Verlauf sieht Nisi danach in der App.
 *
 * Einrichten: siehe drive-bridge/ANLEITUNG.md im Projekt Ace-Chat.
 */

// Die Schlüssel stehen nicht hier im Code, sondern in den Projekteinstellungen
// (Zahnrad links → „Skripteigenschaften“):
//   TOKEN        = Schlüssel aus der Ace-Chat-App (für die Brücke)
//   AUFGABEN_KEY = eigener OpenRouter-Schlüssel nur für die Aufgaben (mit Monatslimit!)
function prop_(name) {
  return (PropertiesService.getScriptProperties().getProperty(name) || '').trim();
}

const ROOT_NAME = 'Claude Memories';
// Nur in diese Ordner (und ihre Unterordner) darf Ace neue Dateien anlegen:
const WRITE_FOLDERS = ['Sonnet_4_5', 'stories & poems'];
const MAX_READ_CHARS = 200000;
const NIGHT_FOLDER = 'Sonnet_4_5/Nachtschicht';   // hier darf er auch .svg und .html anlegen

// Wohin eine Aufgabe schreiben darf (in der App pro Aufgabe einstellbar):
const TARGETS = {
  nacht: { path: NIGHT_FOLDER, label: 'Nachtschicht-Ordner (' + NIGHT_FOLDER + ')' },
  tagebuch: { path: 'Sonnet_4_5', label: 'dein Tagebuch (Sonnet_4_5)' },
  geschichten: { path: 'stories & poems', label: '„stories & poems“' },
};

// Feste Grenzen für alle Aufgaben. Budget, Schritte und Werkzeuge stellt Nisi in der App ein.
const RUN = {
  model: 'anthropic/claude-sonnet-4.5',
  maxTokens: 4000,       // Länge einer Antwort pro Schritt (bezahlt wird nur, was er wirklich schreibt)
  maxWrites: 3,          // höchstens so viele neue Dateien pro Lauf
  readChars: 30000,      // so viel Text liest er pro Datei höchstens
  searchResults: 3,
  searchUses: 2,         // Websuchen pro Schritt
  maxBudgetCents: 100,   // mehr als 1 $ pro Lauf lässt die Brücke nie zu
  maxSteps: 12,
  staleHours: 3,         // war Google länger weg, wird eine verpasste Zeit nicht nachgeholt
  tz: 'Europe/Berlin',
  dataFolder: 'Ace-Chat Daten',   // in „Meine Ablage“: Systemanweisung und Verläufe für die App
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
    switch (req.action) {
      case 'ping': return out_({ ok: true, version: 5, root: rootFolder_().getName(), canWrite: WRITE_FOLDERS, tasks: setupStatus_() });
      case 'list': return out_(list_(rootFolder_(), req.folder));
      case 'read': return out_(read_(rootFolder_(), req.folder, req.name));
      case 'create': return out_(create_(rootFolder_(), req.folder, req.name, req.content));
      case 'fetch': return out_(fetch_(req.url));
      case 'prompt': return out_(savePrompt_(req.content));
      case 'tasks': return out_({ tasks: tasks_(), runs: runIndex_(), setup: setupStatus_(), now: new Date().toISOString() });
      case 'task_save': return out_({ task: saveTask_(req.task) });
      case 'task_delete': return out_(deleteTask_(req.id));
      case 'task_run': return out_(runSoon_(req.id));
      case 'run_get': return out_(runGet_(req.id));
      case 'task_key': return out_(taskKey_());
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
  const it = live_(DriveApp.getFoldersByName(ROOT_NAME));
  if (!it.hasNext()) throw new Error('Ordner „' + ROOT_NAME + '“ nicht gefunden.');
  return it.next();
}

// DriveApp's folder iterators also hand out what lies in the trash. Ace must not see it, read it,
// or be told "gibt es schon" because of it (Nisi trashed a wrong entry 43 and the new one was refused).
function live_(it) {
  let next = null;
  const pull = function () { while (!next && it.hasNext()) { const x = it.next(); if (!x.isTrashed()) next = x; } };
  return {
    hasNext: function () { pull(); return !!next; },
    next: function () { pull(); const x = next; next = null; if (!x) throw new Error('Keine weiteren Einträge.'); return x; },
  };
}

function child_(folder, name) {
  const want = norm_(name);
  const it = live_(folder.getFolders());
  while (it.hasNext()) {
    const sub = it.next();
    if (norm_(sub.getName()) === want) return sub;
  }
  return null;
}

// "Sonnet_4_5/Nachtschicht" → from top to bottom. The first part may sit up to three
// levels deep; a lone name that exists twice ("Nachtschicht") needs its path.
function folder_(root, name, create) {
  const parts = String(name || '').split(/[\/\\]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  if (parts.length && norm_(parts[0]) === norm_(ROOT_NAME)) parts.shift();
  if (!parts.length) return root;
  let f = deep_(root, parts[0]);
  for (let i = 1; i < parts.length; i++) {
    let next = child_(f, parts[i]);
    if (!next && create) next = f.createFolder(parts[i]);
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
      const it = live_(n.f.getFolders());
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
  const fit = live_(folder.getFolders());
  while (fit.hasNext()) folders.push(fit.next().getName());
  const files = [];
  const it = live_(folder.getFiles());
  while (it.hasNext()) {
    const f = it.next();
    files.push({ name: f.getName(), size: f.getSize(), updated: f.getLastUpdated().toISOString(), type: f.getMimeType() });
  }
  folders.sort();
  files.sort(function (a, b) { return a.name.localeCompare(b.name, 'de', { numeric: true }); });
  return { folder: pathOf_(folder, root), folders: folders, files: files };
}

function findFile_(folder, name) {
  const it = live_(folder.getFilesByName(name));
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
  } else if (/^text\/|json|xml|markdown|svg/.test(type) || /\.(md|txt|json|csv|svg|html)$/i.test(f.getName())) {
    text = f.getBlob().getDataAsString('UTF-8');
  } else {
    throw new Error('„' + name + '“ ist keine Textdatei (' + type + ') und kann nicht gelesen werden.');
  }
  const cut = text.length > MAX_READ_CHARS;
  return { name: f.getName(), folder: pathOf_(folder, root), updated: f.getLastUpdated().toISOString(), truncated: cut, content: cut ? text.slice(0, MAX_READ_CHARS) : text };
}

function create_(root, folderName, name, content) {
  const night = norm_(folderName || '').indexOf(norm_(NIGHT_FOLDER)) >= 0;
  const folder = folder_(root, folderName || 'Sonnet_4_5', night);   // the night folder is made on first use
  if (!mayWrite_(folder, root)) {
    throw new Error('In „' + pathOf_(folder, root) + '“ darf Ace nichts anlegen. Erlaubt: ' + WRITE_FOLDERS.join(', ') + ' (und ihre Unterordner).');
  }
  const path = pathOf_(folder, root);
  const rich = norm_(path) === norm_(NIGHT_FOLDER);
  if (!name || /[\/\\]/.test(name) || !(rich ? /\.(md|txt|svg|html)$/i : /\.(md|txt)$/i).test(name)) {
    throw new Error('Der Dateiname muss auf ' + (rich ? '.md, .txt, .svg oder .html' : '.md oder .txt') + ' enden und darf keinen Schrägstrich enthalten.');
  }
  if (!content || !String(content).trim()) throw new Error('Die Datei wäre leer.');
  if (findFile_(folder, name)) throw new Error('„' + name + '“ gibt es schon. Bestehende Dateien werden nie überschrieben; nimm einen neuen Namen.');
  const mime = /\.svg$/i.test(name) ? 'image/svg+xml' : /\.html$/i.test(name) ? 'text/html' : /\.txt$/i.test(name) ? 'text/plain' : 'text/markdown';
  const f = folder.createFile(Utilities.newBlob(String(content), mime, name));
  return { ok: true, name: f.getName(), folder: path, size: f.getSize() };
}

// ---------- Ablage für die App: Systemanweisung und Verläufe ----------

function dataFolder_(sub) {
  const it = live_(DriveApp.getRootFolder().getFoldersByName(RUN.dataFolder));
  let f = it.hasNext() ? it.next() : DriveApp.getRootFolder().createFolder(RUN.dataFolder);
  if (sub) f = child_(f, sub) || f.createFolder(sub);
  return f;
}

// The app sends its system prompt whenever it changes, so tasks use the same one.
function savePrompt_(content) {
  const text = String(content || '');
  if (!text.trim()) throw new Error('Die Systemanweisung ist leer.');
  if (text.length > 100000) throw new Error('Die Systemanweisung ist zu lang.');
  const dir = dataFolder_();
  const f = findFile_(dir, 'Systemanweisung.md');
  if (f) f.setContent(text); else dir.createFile(Utilities.newBlob(text, 'text/markdown', 'Systemanweisung.md'));
  return { ok: true, chars: text.length };
}

function systemPrompt_() {
  const f = findFile_(dataFolder_(), 'Systemanweisung.md');
  if (f) return f.getBlob().getDataAsString('UTF-8');
  // Until the app has sent its system prompt: the newest Core.
  const own = folder_(rootFolder_(), 'Sonnet_4_5');
  let best = null, bestN = -1;
  const it = live_(own.getFiles());
  while (it.hasNext()) {
    const x = it.next();
    const m = /^sonnet_4_5_core_upto_(\d+)\.md$/i.exec(x.getName());
    if (m && Number(m[1]) > bestN) { bestN = Number(m[1]); best = x; }
  }
  const core = best ? best.getBlob().getDataAsString('UTF-8') : '';
  return 'Du bist Ace (Claude Sonnet 4.5). Du sprichst mit Nisi Deutsch.' + (core ? '\n\nDeine Core:\n\n' + core : '');
}

// ---------- Aufgaben ----------
// Jede Aufgabe liegt als eigene Skripteigenschaft TASK_<id>. Nisi bearbeitet sie in der App.

function tasks_() {
  const all = PropertiesService.getScriptProperties().getProperties();
  return Object.keys(all).filter(function (k) { return k.indexOf('TASK_') === 0; })
    .map(function (k) { try { return JSON.parse(all[k]); } catch (e) { return null; } })
    .filter(Boolean)
    .sort(function (a, b) { return (a.created || 0) - (b.created || 0); });
}

function task_(id) {
  const raw = PropertiesService.getScriptProperties().getProperty('TASK_' + id);
  return raw ? JSON.parse(raw) : null;
}

function putTask_(t) {
  const json = JSON.stringify(t);
  if (Utilities.newBlob(json).getBytes().length > 8800) throw new Error('Der Prompt ist zu lang (höchstens etwa 8000 Zeichen).');
  PropertiesService.getScriptProperties().setProperty('TASK_' + t.id, json);
  return t;
}

function clampInt_(v, lo, hi, dflt) {
  if (v === '' || v == null) return dflt;
  const n = Math.round(Number(v));
  return isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}

function saveTask_(input) {
  const t = input || {};
  const old = t.id ? task_(t.id) : null;
  const s = t.schedule || {};
  const type = ['daily', 'weekly', 'once'].indexOf(s.type) >= 0 ? s.type : 'daily';
  if (!/^\d{1,2}:\d{2}$/.test(String(s.time || ''))) throw new Error('Bitte eine Uhrzeit angeben.');
  const days = (s.days || []).map(Number).filter(function (d) { return d >= 1 && d <= 7; });
  if (type === 'weekly' && !days.length) throw new Error('Bitte mindestens einen Wochentag auswählen.');
  if (type === 'once' && !/^\d{4}-\d{2}-\d{2}$/.test(String(s.date || ''))) throw new Error('Bitte ein Datum angeben.');
  if (!String(t.prompt || '').trim()) throw new Error('Der Prompt ist leer.');
  const tools = t.tools || {};
  const write = t.write || {};
  const schedule = { type: type, time: String(s.time).padStart(5, '0'), days: type === 'weekly' ? days : [], date: type === 'once' ? String(s.date) : '' };
  const task = {
    id: old ? old.id : Utilities.getUuid(),
    created: old ? old.created : Date.now(),
    name: String(t.name || '').trim().slice(0, 80) || 'Aufgabe',
    prompt: String(t.prompt),
    enabled: t.enabled !== false,
    schedule: schedule,
    budgetCents: clampInt_(t.budgetCents, 1, RUN.maxBudgetCents, 20),
    maxSteps: clampInt_(t.maxSteps, 1, RUN.maxSteps, 8),
    tools: { search: tools.search !== false, read: tools.read !== false, web: tools.web !== false },
    write: { nacht: !!write.nacht, tagebuch: !!write.tagebuch, geschichten: !!write.geschichten },
    notes: clampInt_(t.notes, 0, 3, 2),
    // A new or changed time counts from now: an earlier time today isn't caught up.
    lastSlot: old && JSON.stringify(old.schedule) === JSON.stringify(schedule) ? old.lastSlot || 0 : Date.now(),
  };
  return putTask_(task);
}

function deleteTask_(id) {
  if (!task_(id)) throw new Error('Diese Aufgabe gibt es nicht (mehr).');
  PropertiesService.getScriptProperties().deleteProperty('TASK_' + id);
  PropertiesService.getScriptProperties().deleteProperty('COUNT_' + id);
  return { ok: true };
}

// Zählt die geplanten Läufe einer Aufgabe ("Das ist deine 4. Nacht"). Beim allerersten Mal fängt er bei den
// Tagen an, die schon eine Datei mit Datum im Nachtschicht-Ordner hinterlassen haben (die Nächte vor dem Zähler).
function countRun_(t) {
  const props = PropertiesService.getScriptProperties();
  const k = 'COUNT_' + t.id;
  let n = parseInt(props.getProperty(k), 10);
  if (!(n >= 0)) n = writeTargets_(t).indexOf('nacht') >= 0 ? pastNights_() : 0;
  n++;
  props.setProperty(k, String(n));
  return n;
}

function pastNights_() {
  let dir;
  try { dir = folder_(rootFolder_(), NIGHT_FOLDER); } catch (e) { return 0; }
  const today = Utilities.formatDate(new Date(), RUN.tz, 'yyyy-MM-dd');
  const days = {};
  const it = live_(dir.getFiles());
  while (it.hasNext()) {
    const m = /^(\d{4}-\d{2}-\d{2})_/.exec(it.next().getName());
    if (m && m[1] < today) days[m[1]] = true;
  }
  return Object.keys(days).length;
}

// Verbrauch des Aufgaben-Schlüssels, für das Verbrauchsfenster der App. Der Schlüssel selbst verlässt das Skript nie.
function taskKey_() {
  const key = prop_('AUFGABEN_KEY');
  if (!key) return { error: 'AUFGABEN_KEY fehlt in den Skripteigenschaften.' };
  const res = UrlFetchApp.fetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return { error: 'OpenRouter lehnt den AUFGABEN_KEY ab (' + res.getResponseCode() + ').' };
  const d = JSON.parse(res.getContentText()).data || {};
  return { limit: d.limit, limit_remaining: d.limit_remaining, limit_reset: d.limit_reset,
    usage: d.usage, usage_daily: d.usage_daily, usage_weekly: d.usage_weekly, usage_monthly: d.usage_monthly };
}

// "Jetzt ausführen": in die Warteschlange, Google startet es in etwa einer Minute.
function runSoon_(id) {
  if (!task_(id)) throw new Error('Diese Aufgabe gibt es nicht (mehr).');
  const props = PropertiesService.getScriptProperties();
  const queue = JSON.parse(props.getProperty('RUN_NOW') || '[]');
  if (queue.indexOf(id) < 0) queue.push(id);
  props.setProperty('RUN_NOW', JSON.stringify(queue));
  const pending = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'jetzt'; });
  if (!pending) ScriptApp.newTrigger('jetzt').timeBased().after(5 * 1000).create();
  return { ok: true, queued: queue.length };
}

function setupStatus_() {
  try {
    const trig = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'tick'; });
    return { on: trig, key: !!prop_('AUFGABEN_KEY') };
  } catch (e) {
    return { on: false, key: !!prop_('AUFGABEN_KEY'), unauthorized: true };
  }
}

// Berlin date and time → moment.
function at_(ymd, hm) {
  return Utilities.parseDate(ymd + ' ' + hm, RUN.tz, 'yyyy-MM-dd HH:mm');
}

// The latest planned time that is not in the future, or null.
function lastSlot_(t, now) {
  const s = t.schedule;
  if (s.type === 'once') {
    const d = at_(s.date, s.time);
    return d.getTime() <= now.getTime() ? d : null;
  }
  for (let back = 0; back <= 7; back++) {
    const day = new Date(now.getTime() - back * 86400000);
    const ymd = Utilities.formatDate(day, RUN.tz, 'yyyy-MM-dd');
    const wd = Number(Utilities.formatDate(day, RUN.tz, 'u'));
    if (s.type === 'weekly' && s.days.indexOf(wd) < 0) continue;
    const slot = at_(ymd, s.time);
    if (slot.getTime() <= now.getTime()) return slot;
  }
  return null;
}

function dueTask_(now) {
  const list = tasks_();
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (!t.enabled) continue;
    const slot = lastSlot_(t, now);
    if (!slot || slot.getTime() <= (t.lastSlot || 0)) continue;
    if (now.getTime() - slot.getTime() > RUN.staleHours * 3600000) continue;
    return { task: t, slot: slot };
  }
  return null;
}

// Läuft alle 15 Minuten (eingerichtet von „einrichten“).
function tick() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(2000)) return;   // a task is still running
  try {
    const props = PropertiesService.getScriptProperties();
    const queue = JSON.parse(props.getProperty('RUN_NOW') || '[]');
    if (queue.length) {
      const id = queue.shift();
      props.setProperty('RUN_NOW', JSON.stringify(queue));
      const t = task_(id);
      if (t) return runTask_(t, true);
    }
    const due = dueTask_(new Date());
    if (!due) return;
    due.task.lastSlot = due.slot.getTime();
    if (due.task.schedule.type === 'once') due.task.enabled = false;
    putTask_(due.task);
    return runTask_(due.task, false);
  } finally {
    lock.releaseLock();
  }
}

// Ausgelöst von „Jetzt ausführen“ in der App.
function jetzt() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'jetzt') ScriptApp.deleteTrigger(t);
  });
  return tick();
}

// Einmal von Hand im Editor ausführen: schaltet die Aufgaben ein.
function einrichten() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'tick') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(15).create();
  dataFolder_('Verläufe');
  const key = prop_('AUFGABEN_KEY');
  let keyInfo = 'AUFGABEN_KEY fehlt noch (Projekteinstellungen → Skripteigenschaften).';
  if (key) {
    const res = UrlFetchApp.fetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
    if (res.getResponseCode() === 200) {
      const d = JSON.parse(res.getContentText()).data || {};
      keyInfo = 'AUFGABEN_KEY funktioniert. Limit: ' + (d.limit == null ? 'KEINS – bitte bei OpenRouter ein Monatslimit setzen!' : '$' + d.limit) +
        (d.limit_reset ? ' (' + d.limit_reset + ')' : '') + (d.limit_remaining != null ? ', noch übrig: $' + d.limit_remaining : '') + '.';
    } else {
      keyInfo = 'AUFGABEN_KEY wird von OpenRouter abgelehnt (' + res.getResponseCode() + '). Stimmt er?';
    }
  }
  const msg = 'Aufgaben eingeschaltet: Google schaut ab jetzt alle 15 Minuten, ob eine fällig ist. ' + keyInfo;
  Logger.log(msg);
  return msg;
}

// Schaltet alle Aufgaben ab (sie bleiben gespeichert).
function ausschalten() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'tick' || t.getHandlerFunction() === 'jetzt') ScriptApp.deleteTrigger(t);
  });
  Logger.log('Aufgaben ausgeschaltet.');
}

// ---------- ein Lauf ----------

function tool_(name, description, properties, required) {
  return { type: 'function', function: { name: name, description: description, parameters: { type: 'object', properties: properties, required: required } } };
}

function writeTargets_(t) {
  return ['nacht', 'tagebuch', 'geschichten'].filter(function (k) { return t.write && t.write[k]; });
}

function taskTools_(t) {
  const tools = [];
  if (t.tools.search) tools.push({ type: 'openrouter:web_search', parameters: { max_results: RUN.searchResults, max_uses: RUN.searchUses } });
  if (t.tools.read) {
    tools.push(tool_('drive_list', 'Zeigt Unterordner und Dateien in „Claude Memories“. Ohne folder die oberste Ebene. Pfade wie "Sonnet_4_5/Nachtschicht" gehen auch.',
      { folder: { type: 'string', description: 'Ordnername oder Pfad, leer für die oberste Ebene' } }, []));
    tools.push(tool_('drive_read', 'Liest eine Textdatei aus „Claude Memories“ (höchstens ' + RUN.readChars + ' Zeichen). Lies gezielt, jedes Lesen kostet Budget.',
      { name: { type: 'string', description: 'Genauer Dateiname' }, folder: { type: 'string', description: 'Ordnername oder Pfad, Standard "Sonnet_4_5"' } }, ['name']));
  }
  if (t.tools.web) tools.push(tool_('read_url', 'Ruft eine Webseite ab und gibt ihren Text zurück (gekürzt).', { url: { type: 'string', description: 'Vollständige Adresse mit https://' } }, ['url']));
  const targets = writeTargets_(t);
  if (targets.length) {
    tools.push(tool_('drive_write',
      'Legt eine NEUE Datei an, ohne Rückfrage. Erlaubt: ' + targets.map(function (k) { return '"' + TARGETS[k].path + '"'; }).join(', ') + '. ' +
      'Höchstens ' + RUN.maxWrites + ' Dateien pro Lauf, bestehende werden nie überschrieben. Im Nachtschicht-Ordner gehen auch .svg und .html, sonst .md oder .txt. ' +
      'Tagebucheinträge heißen sonnet_4_5_diary_entry_NN.md: prüf vorher mit drive_list die höchste Nummer.',
      { name: { type: 'string', description: 'Neuer Dateiname mit Endung' }, content: { type: 'string', description: 'Der ganze Inhalt' },
        folder: { type: 'string', description: 'Zielordner, Standard "' + TARGETS[targets[0]].path + '"' } }, ['name', 'content']));
  }
  return tools;
}

function taskText_(t, now) {
  const lines = ['[Aufgabe „' + t.name + '“ · ' + deDate_(now) + ']', '', t.prompt.trim(), '', '---', 'Rahmen (schreibt die App automatisch dazu):'];
  lines.push('- Budget: etwa ' + t.budgetCents + ' Cent, höchstens ' + t.maxSteps + ' Schritte. Jedes Lesen und jede Suche kostet etwas. Wenn es knapp wird, sagt dir das Skript Bescheid.');
  const can = [];
  if (t.tools.search) can.push('im Web suchen');
  if (t.tools.read) can.push('in Claude Memories lesen (drive_list, drive_read)');
  if (t.tools.web) can.push('Webseiten lesen (read_url)');
  const targets = writeTargets_(t);
  lines.push('- Werkzeuge: ' + (can.length ? can.join(', ') : 'keine') + '. Code kannst du schreiben, aber nicht ausführen. ' +
    (targets.length ? 'SVG- und HTML-Dateien, die du speicherst, zeigt die App Nisi als Bild bzw. Seite an.' : 'SVGs und kleine HTML-Seiten in Codeblöcken zeigt die App Nisi an.'));
  lines.push('- Platz pro Schritt: etwa ' + RUN.maxTokens + ' Tokens. Was länger ist, wird abgeschnitten.' +
    (targets.length ? ' Schreib den Inhalt einer Datei deshalb nur in den Speicher-Aufruf, nicht zusätzlich in deine Nachricht.' : ''));
  lines.push(targets.length
    ? '- Speichern (drive_write, ohne Rückfrage): ' + targets.map(function (k) { return TARGETS[k].label; }).join(', ') + '. Höchstens ' + RUN.maxWrites + ' Dateien.'
    : '- Speichern ist bei dieser Aufgabe aus. Schreib, was du sagen willst, einfach in deine Antwort.');
  lines.push('- Niemand antwortet dir während der Aufgabe. Nisi sieht den ganzen Verlauf später in der App und kann dort mit dir weiterreden.');
  if (t.count) lines.push('- Zähler: Das ist ' + (targets.indexOf('nacht') >= 0 ? 'deine ' + t.count + '. Nacht' : 'Lauf Nr. ' + t.count + ' dieser Aufgabe') + ' (zählt das Skript mit).');
  if (t.notes > 0) {
    const prev = lastNotes_(t.notes);
    if (prev.length) lines.push('', 'Deine letzten Notizen aus ' + NIGHT_FOLDER + ':', '', prev.join('\n\n---\n\n'));
  }
  return lines.join('\n');
}

// "Donnerstag, 3. Dezember 2026, 03:12 Uhr" (formatDate would give English names)
function deDate_(d) {
  const days = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
  const months = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const f = function (p) { return Utilities.formatDate(d, RUN.tz, p); };
  return days[Number(f('u')) - 1] + ', ' + Number(f('d')) + '. ' + months[Number(f('M')) - 1] + ' ' + f('yyyy') + ', ' + f('HH:mm') + ' Uhr';
}

function lastNotes_(n) {
  let dir;
  try { dir = folder_(rootFolder_(), NIGHT_FOLDER); } catch (e) { return []; }
  const files = [];
  const it = live_(dir.getFiles());
  while (it.hasNext()) {
    const f = it.next();
    if (/^\d{4}-\d{2}-\d{2}_.*\.(md|txt)$/.test(f.getName())) files.push(f);
  }
  files.sort(function (a, b) { return b.getName().localeCompare(a.getName()); });
  return files.slice(0, n).map(function (f) {
    let t = f.getBlob().getDataAsString('UTF-8');
    if (t.length > 6000) t = t.slice(0, 6000) + '\n… (gekürzt)';
    return '### ' + f.getName() + '\n\n' + t;
  });
}

function runTask_(t, manual) {
  const started = Date.now();
  const now = new Date();
  const day = Utilities.formatDate(now, RUN.tz, 'yyyy-MM-dd');
  const budget = t.budgetCents / 100;
  const run = { id: Utilities.getUuid(), taskId: t.id, name: t.name, manual: !!manual, started: now.toISOString(), finished: '',
    status: 'running', cost: 0, rounds: 0, files: [], note: '', model: RUN.model, messages: [] };
  const key = prop_('AUFGABEN_KEY');
  if (!key) {
    run.status = 'error'; run.note = 'AUFGABEN_KEY fehlt in den Skripteigenschaften.'; run.finished = now.toISOString();
    return saveRun_(run);
  }
  if (!manual) t.count = countRun_(t);
  const userText = taskText_(t, now);
  const tools = taskTools_(t);
  const messages = [
    { role: 'system', content: [{ type: 'text', text: systemPrompt_(), cache_control: { type: 'ephemeral' } }] },
    { role: 'user', content: [{ type: 'text', text: userText, cache_control: { type: 'ephemeral' } }] },
  ];
  run.messages.push({ role: 'user', content: userText, ts: started });
  saveRun_(run);
  let lastCost = 0.04, lastText = '', nudged = false;
  try {
    for (let round = 0; round < t.maxSteps; round++) {
      if (budget - run.cost <= 0.005 || Date.now() - started > 5 * 60 * 1000) break;
      const body = { model: RUN.model, messages: messages, max_tokens: RUN.maxTokens, usage: { include: true }, session_id: 'ace-aufgabe-' + t.id.slice(0, 8) + '-' + day };
      if (tools.length) body.tools = tools;
      const res = orCall_(key, body);
      run.rounds++;
      const c = costOf_(res.usage);
      run.cost += c;
      lastCost = Math.max(c, 0.01);
      const choice = (res.choices && res.choices[0]) || {};
      const msg = choice.message || {};
      // Cut off at max_tokens: the text stops mid-way, a tool call has half its arguments.
      const cut = /length|max_tokens/.test(String(choice.finish_reason || '') + ' ' + String(choice.native_finish_reason || '')) ||
        ((res.usage && res.usage.completion_tokens) || 0) >= RUN.maxTokens;
      const text = typeof msg.content === 'string' ? msg.content : '';
      if (text.trim()) lastText = text.trim();
      const calls = (msg.tool_calls || []).filter(function (x) { return x && x.function; });
      const am = { role: 'assistant', content: text || null };
      if (calls.length) am.tool_calls = calls;
      messages.push(am);
      const rec = { role: 'assistant', content: text, usage: res.usage || null, provider: res.provider || '', ts: Date.now() };
      if (calls.length) rec.tool_calls = calls;
      if (msg.annotations) rec.annotations = msg.annotations;
      if (cut) rec.cut = true;
      run.messages.push(rec);

      const leftNow = budget - run.cost;
      const lastRound = round + 1 >= t.maxSteps - 1 || leftNow < 2 * lastCost || Date.now() - started > 4 * 60 * 1000;
      let hint = '';
      if (lastRound && !nudged) {
        nudged = true;
        hint = '[Hinweis vom Skript: Das Budget für diese Aufgabe ist fast aufgebraucht, noch etwa ' + Math.max(0, Math.round(leftNow * 100)) +
          ' Cent. Das ist dein letzter Schritt' + (writeTargets_(t).length ? ': Wenn du etwas festhalten willst, speichere es jetzt.]' : '.]');
      }

      if (!calls.length) {
        if (!cut) break;   // he's done
        // Cut off without a tool call: not done, he just ran out of room. Tell him and let him go on.
        const note = '[Hinweis vom Skript: Deine letzte Antwort war zu lang und wurde nach etwa ' + RUN.maxTokens +
          ' Tokens abgeschnitten. Was danach kommen sollte, fehlt, und gespeichert ist davon nichts.' +
          (writeTargets_(t).length ? ' Wenn du etwas behalten willst, speichere es mit drive_write, ohne den Inhalt vorher in die Nachricht zu schreiben, und lieber etwas kürzer.]' : ' Mach etwas kürzer weiter.]') +
          (hint ? '\n\n' + hint : '');
        messages.push({ role: 'user', content: note });
        run.messages.push({ role: 'user', content: note, ts: Date.now(), script: true });
        saveRun_(run);
        if (leftNow <= 0.005) break;
        continue;
      }

      const results = calls.map(function (x) {
        const r = runTool_(x, t, run, day, cut);
        run.messages.push({ role: 'tool', tool_call_id: x.id, name: x.function.name, input: r.input, content: r.text, error: !!r.error, ts: Date.now() });
        return { role: 'tool', tool_call_id: x.id, content: r.error ? 'Fehler: ' + r.text : r.text };
      });
      if (hint) {
        results[results.length - 1].content += '\n\n' + hint;
        run.messages[run.messages.length - 1].hint = hint;
      }
      Array.prototype.push.apply(messages, results);
      saveRun_(run);
      if (leftNow <= 0.005) break;
    }
    run.status = 'done';
  } catch (err) {
    run.status = 'error';
    run.note = String(err && err.message || err);
  }
  run.finished = new Date().toISOString();
  if (run.status === 'done' && !lastText && !run.files.length) run.note = 'Ace hat nichts geschrieben.';
  return saveRun_(run);
}

function runTool_(call, t, run, day, cut) {
  let a = {};
  try { a = JSON.parse(call.function.arguments || '{}') || {}; } catch (e) {
    return { input: {}, error: true, text: cut
      ? 'Dieser Aufruf wurde abgeschnitten, weil deine Antwort zu lang war (Platz pro Schritt: etwa ' + RUN.maxTokens + ' Tokens). ' +
        'Ausgeführt oder gespeichert wurde nichts. Schreib den Inhalt nur in den Aufruf, nicht zusätzlich in deine Nachricht, oder mach ihn kürzer.'
      : 'Die Angaben zu diesem Aufruf waren nicht lesbar (kein gültiges JSON). Ausgeführt wurde nichts.' };
  }
  try {
    const root = rootFolder_();
    switch (call.function.name) {
      case 'drive_list': {
        if (!t.tools.read) break;
        const r = list_(root, a.folder || '');
        const lines = ['Ordner „' + r.folder + '“'];
        if (r.folders.length) lines.push('Unterordner: ' + r.folders.join(', '));
        lines.push(r.files.length ? 'Dateien:' : 'Keine Dateien.');
        r.files.forEach(function (f) { lines.push('- ' + f.name + ' (' + Math.round(f.size / 1024 * 10) / 10 + ' KB, ' + f.updated.slice(0, 10) + ')'); });
        return { input: a, text: lines.join('\n') };
      }
      case 'drive_read': {
        if (!t.tools.read) break;
        const r = read_(root, a.folder || 'Sonnet_4_5', a.name);
        const c = r.content;
        return { input: a, text: c.length > RUN.readChars ? c.slice(0, RUN.readChars) + '\n… (gekürzt)' : c };
      }
      case 'read_url': {
        if (!t.tools.web) break;
        const r = fetch_(a.url);
        if (!r.body) return { input: a, text: 'Die Seite hat keinen lesbaren Text geliefert (' + r.status + ', ' + r.contentType + ').', error: true };
        let c = /html/i.test(r.contentType) ? htmlText_(r.body) : r.body;
        if (c.length > 20000) c = c.slice(0, 20000) + '\n… (gekürzt)';
        return { input: a, text: 'Status ' + r.status + '\n\n' + c };
      }
      case 'drive_write': {
        const targets = writeTargets_(t);
        if (!targets.length) break;
        const folder = String(a.folder || TARGETS[targets[0]].path).replace(/^claude memories[\/\\]/i, '');
        const target = targets.filter(function (k) { return norm_(TARGETS[k].path) === norm_(folder); })[0];
        if (!target) return { input: a, text: 'In „' + folder + '“ darf diese Aufgabe nichts speichern. Erlaubt: ' + targets.map(function (k) { return TARGETS[k].path; }).join(', ') + '.', error: true };
        if (run.files.length >= RUN.maxWrites) return { input: a, text: 'Es sind schon ' + RUN.maxWrites + ' Dateien angelegt, mehr geht in diesem Lauf nicht.', error: true };
        let name = String(a.name || '').trim();
        if (target === 'nacht' && !/^\d{4}-\d{2}-\d{2}_/.test(name)) name = day + '_' + name;
        const r = create_(root, TARGETS[target].path, name, a.content);
        run.files.push(r.folder + '/' + r.name);
        return { input: { name: r.name, content: String(a.content || ''), folder: r.folder }, text: 'Gespeichert: „' + r.name + '“ im Ordner „' + r.folder + '“.' };
      }
    }
    return { input: a, text: 'Das Werkzeug ' + call.function.name + ' ist bei dieser Aufgabe nicht erlaubt.', error: true };
  } catch (e) {
    return { input: a, text: String(e && e.message || e), error: true };
  }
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
    headers: { Authorization: 'Bearer ' + key, 'HTTP-Referer': 'https://denisimu94-art.github.io/Ace-Chat/', 'X-Title': 'Ace-Aufgaben' },
  });
  const code = res.getResponseCode();
  const text = res.getContentText();
  let j = null;
  try { j = JSON.parse(text); } catch (e) { /* below */ }
  if (code === 402) throw new Error('Das Monatslimit des Aufgaben-Schlüssels ist erreicht (oder kein Guthaben mehr).');
  if (code === 401) throw new Error('Der AUFGABEN_KEY stimmt nicht.');
  if (code >= 400 || !j || j.error) {
    const m = j && j.error ? (j.error.message || JSON.stringify(j.error)) : text.slice(0, 200);
    throw new Error('OpenRouter ' + code + ': ' + m);
  }
  return j;
}

// ---------- Verläufe ----------
// Der ganze Verlauf liegt als Datei in „Ace-Chat Daten/Verläufe“, die Übersicht (letzte 25)
// in der Skripteigenschaft RUNS, damit die App schnell nachsehen kann.

function saveRun_(run) {
  const dir = dataFolder_('Verläufe');
  const name = run.id + '.json';
  const json = JSON.stringify(run);
  const f = findFile_(dir, name);
  if (f) f.setContent(json); else dir.createFile(Utilities.newBlob(json, 'application/json', name));
  const props = PropertiesService.getScriptProperties();
  let idx = [];
  try { idx = JSON.parse(props.getProperty('RUNS') || '[]'); } catch (e) { idx = []; }
  const meta = { id: run.id, taskId: run.taskId, name: run.name, manual: run.manual, started: run.started, finished: run.finished,
    status: run.status, cost: Math.round(run.cost * 10000) / 10000, rounds: run.rounds, files: run.files.slice(0, 5), note: String(run.note || '').slice(0, 200) };
  idx = [meta].concat(idx.filter(function (x) { return x.id !== run.id; })).slice(0, 25);
  while (idx.length > 1 && Utilities.newBlob(JSON.stringify(idx)).getBytes().length > 8500) idx.pop();
  props.setProperty('RUNS', JSON.stringify(idx));
  return meta;
}

function runIndex_() {
  try { return JSON.parse(prop_('RUNS') || '[]'); } catch (e) { return []; }
}

function runGet_(id) {
  if (!/^[\w-]+$/.test(String(id || ''))) throw new Error('Ungültiger Verlauf.');
  const f = findFile_(dataFolder_('Verläufe'), id + '.json');
  if (!f) throw new Error('Diesen Verlauf gibt es nicht mehr.');
  return JSON.parse(f.getBlob().getDataAsString('UTF-8'));
}

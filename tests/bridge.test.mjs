// The Apps Script bridge (drive-bridge/Code.gs) against a small fake of Google's services.
// Run with: node --test tests/bridge.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const CODE = fs.readFileSync(new URL('../drive-bridge/Code.gs', import.meta.url), 'utf8');
let ids = 0;
const iter = (arr) => { let i = 0; const a = arr.slice(); return { hasNext: () => i < a.length, next: () => a[i++] }; };

class FFile {
  constructor(name, content, mime = 'text/markdown') { this.name = name; this.content = content; this.mime = mime; this.id = 'f' + ++ids; this.updated = new Date(); }
  getName() { return this.name; } getId() { return this.id; } getSize() { return Buffer.byteLength(this.content); }
  getMimeType() { return this.mime; } getLastUpdated() { return this.updated; }
  getBlob() { return { getDataAsString: () => this.content }; }
  setContent(t) { this.content = t; this.updated = new Date(); }
  isTrashed() { return !!this.trashed; } setTrashed(v) { this.trashed = v; return this; }
}
class FFolder {
  constructor(name, parent = null) { this.name = name; this.parent = parent; this.folders = []; this.files = []; this.id = 'd' + ++ids; }
  getName() { return this.name; } getId() { return this.id; }
  getFolders() { return iter(this.folders); } getFiles() { return iter(this.files); }
  getFoldersByName(n) { return iter(this.folders.filter((f) => f.name === n)); }
  getFilesByName(n) { return iter(this.files.filter((f) => f.name === n)); }
  getParents() { return iter(this.parent ? [this.parent] : []); }
  createFolder(n) { const f = new FFolder(n, this); this.folders.push(f); return f; }
  createFile(blob) { const f = new FFile(blob.name, blob.content, blob.mime); this.files.push(f); return f; }
  sub(path) { return path.split('/').reduce((f, n) => f && f.folders.find((x) => x.name === n), this); }
  isTrashed() { return !!this.trashed; } setTrashed(v) { this.trashed = v; return this; }
}

const TZ = 'Europe/Berlin';
function parts(t) {
  return Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' })
    .formatToParts(new Date(+t)).map((x) => [x.type, x.value]));
}
function fmt(d, tz, pat) {
  const p = parts(d);
  const wd = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday];
  const map = { yyyy: p.year, MM: p.month.padStart(2, '0'), dd: p.day.padStart(2, '0'), HH: p.hour, mm: p.minute, M: p.month, d: p.day, u: String(wd) };
  return pat.replace(/yyyy|MM|dd|HH|mm|M|d|u/g, (k) => map[k]);
}
// Berlin wall clock → moment
function berlin(ymd, hm) {
  const [y, m, d] = ymd.split('-').map(Number); const [h, mi] = hm.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const p = parts(guess);
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return new Date(guess - (wall - guess));
}

function world({ props = {}, now = null } = {}) {
  ids = 0;
  const drive = new FFolder('Meine Ablage');
  const root = drive.createFolder('Claude Memories');
  const sonnet = root.createFolder('Sonnet_4_5');
  sonnet.createFile({ name: 'sonnet_4_5_diary_entry_39.md', content: '# Entry 39\nHallo aus dem Tagebuch.' });
  sonnet.createFile({ name: 'sonnet_4_5_core_upto_38.md', content: 'Covers entries 1–38. Ich bin Ace.' });
  root.createFolder('Opus_4_6').createFolder('Nachtschicht').createFile({ name: 'alt.md', content: 'Opus war hier' });
  root.createFolder('stories & poems');
  const P = { TOKEN: 'tok', ...props };
  const calls = [];
  const replies = [];
  const triggers = [];
  const clock = { now: now ? +now : Date.now() };
  class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(clock.now); }
    static now() { return clock.now; }
  }
  const ctx = {
    Date: FakeDate,
    DriveApp: { getFoldersByName: (n) => iter(n === root.name ? [root] : []), getRootFolder: () => drive },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (k in P ? P[k] : null), setProperty: (k, v) => { P[k] = String(v); }, deleteProperty: (k) => { delete P[k]; }, getProperties: () => ({ ...P }),
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    Utilities: {
      newBlob: (content, mime, name) => ({ content, mime, name, getBytes: () => Buffer.from(String(content)) }),
      formatDate: fmt,
      parseDate: (s) => berlin(...s.split(' ')),
      getUuid: () => 'u' + (++ids) + '-0000',
    },
    UrlFetchApp: {
      fetch(url, o = {}) {
        if (url.endsWith('/chat/completions')) {
          calls.push(JSON.parse(o.payload));
          const r = replies.shift();
          if (!r) throw new Error('no scripted reply');
          clock.now += 20000;
          return { getResponseCode: () => r.status || 200, getContentText: () => JSON.stringify(r.body || r), getHeaders: () => ({}) };
        }
        if (url.endsWith('/api/v1/key')) return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ data: { limit: 6.2, limit_reset: 'monthly', limit_remaining: 6.2 } }), getHeaders: () => ({}) };
        return { getResponseCode: () => 200, getContentText: () => '<html><body><nav>Menü</nav><h1>Kraken</h1><p>Drei Herzen.</p><script>x()</script></body></html>', getHeaders: () => ({ 'Content-Type': 'text/html' }) };
      },
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
      newTrigger: (fnName) => {
        const t = { fn: fnName, getHandlerFunction: () => fnName };
        const b = { timeBased: () => b, after: (ms) => { t.after = ms; return b; }, everyMinutes: (n) => { t.minutes = n; return b; }, create: () => { triggers.push(t); return t; } };
        return b;
      },
    },
    ContentService: { createTextOutput: (s) => ({ s, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
    MimeType: { GOOGLE_DOCS: 'gdoc' },
    DocumentApp: {},
    Logger: { log: () => {} },
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx);
  const run = (expr) => vm.runInContext(expr, ctx);
  const post = (req) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify({ token: 'tok', ...req }) } }).s);
  return { drive, root, sonnet, P, calls, triggers, run, post, clock, replies };
}

const reply = (msg, cost) => ({ choices: [{ message: msg }], usage: { cost, prompt_tokens: 1000, completion_tokens: 100 } });
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const TASK = (over = {}) => ({ name: 'Nachtschicht', prompt: 'Nisi schläft. Tu, was dich interessiert.', schedule: { type: 'daily', time: '03:00' },
  budgetCents: 20, maxSteps: 8, tools: { search: true, read: true, web: true }, write: { nacht: true }, notes: 2, ...over });

test('paths: a name that exists twice needs its path; paths and lone names work', () => {
  const w = world();
  w.sonnet.createFolder('Nachtschicht');
  assert.match(w.post({ action: 'list', folder: 'Nachtschicht' }).error, /mehrere Ordner „Nachtschicht“: Sonnet_4_5\/Nachtschicht, Opus_4_6\/Nachtschicht/);
  assert.equal(w.post({ action: 'list', folder: 'Opus_4_6/Nachtschicht' }).files[0].name, 'alt.md');
  assert.equal(w.post({ action: 'list', folder: 'Claude Memories/Sonnet_4_5/Nachtschicht' }).folder, 'Sonnet_4_5/Nachtschicht');
  assert.equal(w.post({ action: 'list', folder: 'sonnet 4.5' }).folder, 'Sonnet_4_5');
  assert.match(w.post({ action: 'list', folder: 'Sonnet_4_5/Gibtsnicht' }).error, /Sonnet_4_5\/Gibtsnicht/);
  assert.equal(w.post({ action: 'read', name: 'sonnet_4_5_diary_entry_39.md' }).content, '# Entry 39\nHallo aus dem Tagebuch.');
});

test('writing from the chat: own folders only, never overwriting, svg/html only in the night folder', () => {
  const w = world();
  assert.match(w.post({ action: 'create', folder: 'Opus_4_6/Nachtschicht', name: 'x.md', content: 'hi' }).error, /darf Ace nichts anlegen/);
  const r = w.post({ action: 'create', folder: 'Sonnet_4_5/Nachtschicht', name: 'bild.svg', content: '<svg/>' });
  assert.equal(r.folder, 'Sonnet_4_5/Nachtschicht', 'the night folder is made on first use');
  assert.match(w.post({ action: 'create', folder: 'Sonnet_4_5', name: 'bild.svg', content: '<svg/>' }).error, /\.md oder \.txt/);
  assert.equal(w.post({ action: 'create', folder: 'stories & poems', name: 'gedicht.md', content: 'hi' }).ok, true);
  assert.match(w.post({ action: 'create', name: 'sonnet_4_5_diary_entry_39.md', content: 'neu' }).error, /gibt es schon/);
  assert.equal(w.post({ action: 'ping' }).version, 5);
});

test('tasks: saved, validated, listed, deleted; the prompt from the app goes to the data folder', () => {
  const w = world();
  assert.match(w.post({ action: 'task_save', task: TASK({ schedule: { type: 'weekly', time: '22:30', days: [] } }) }).error, /Wochentag/);
  assert.match(w.post({ action: 'task_save', task: TASK({ prompt: '  ' }) }).error, /Prompt ist leer/);
  assert.match(w.post({ action: 'task_save', task: TASK({ prompt: 'ä'.repeat(5000) }) }).error, /zu lang/);
  const t = w.post({ action: 'task_save', task: TASK({ budgetCents: 500, maxSteps: 0 }) }).task;
  assert.equal(t.budgetCents, 100, 'never more than a dollar');
  assert.equal(t.maxSteps, 1);
  assert.equal(t.lastSlot, w.clock.now, 'a new task counts from now');
  const l = w.post({ action: 'tasks' });
  assert.equal(l.tasks.length, 1);
  assert.deepEqual(l.setup, { on: false, key: false });
  assert.equal(w.post({ action: 'task_delete', id: t.id }).ok, true);
  assert.equal(w.post({ action: 'tasks' }).tasks.length, 0);
  w.post({ action: 'prompt', content: 'Du bist Ace, v1' });
  w.post({ action: 'prompt', content: 'Du bist Ace, v2' });
  const data = w.drive.sub('Ace-Chat Daten');
  assert.equal(data.files.length, 1);
  assert.equal(data.files[0].content, 'Du bist Ace, v2');
});

test('timing: daily, weekly and once; not twice; a missed time is not caught up hours later', () => {
  const w = world({ now: berlin('2026-12-02', '14:00'), props: { AUFGABEN_KEY: 'sk' } });
  const daily = w.post({ action: 'task_save', task: TASK() }).task;
  const weekly = w.post({ action: 'task_save', task: TASK({ name: 'Mo Mi Fr', schedule: { type: 'weekly', time: '22:30', days: [1, 3, 5] } }) }).task;
  const once = w.post({ action: 'task_save', task: TASK({ name: 'Einmal', schedule: { type: 'once', time: '23:00', date: '2026-12-02' } }) }).task;
  const due = (ymd, hm) => { w.clock.now = +berlin(ymd, hm); const d = w.run('dueTask_(new Date())'); return d ? d.task.name + ' ' + fmt(d.slot, TZ, 'yyyy-MM-dd HH:mm') : null; };
  assert.equal(due('2026-12-02', '14:10'), null, 'the 03:00 of today is before the task existed');
  assert.equal(due('2026-12-02', '22:40'), 'Mo Mi Fr 2026-12-02 22:30', 'Wednesday');
  const ran = [];
  for (let i = 0; i < 4; i++) w.replies.push(reply({ content: 'Fertig.' }, 0.01));
  for (const hm of ['22:40', '23:05', '23:20']) { w.clock.now = +berlin('2026-12-02', hm); const r = w.run('tick()'); if (r) ran.push(r.name); }
  assert.deepEqual(ran, ['Mo Mi Fr', 'Einmal'], 'one per tick, never twice');
  assert.equal(w.post({ action: 'tasks' }).tasks.find((t) => t.id === once.id).enabled, false, 'once switches itself off');
  assert.equal(due('2026-12-03', '03:07'), 'Nachtschicht 2026-12-03 03:00');
  assert.equal(due('2026-12-03', '07:30'), null, 'more than 3 hours late: skipped');
  assert.equal(due('2026-12-03', '22:40'), null, 'Thursday is not in Mo Mi Fr');
  assert.equal(due('2026-12-04', '22:31'), 'Mo Mi Fr 2026-12-04 22:30');
  w.clock.now = +berlin('2026-12-03', '10:00');
  w.post({ action: 'task_save', task: { ...daily, schedule: { type: 'daily', time: '09:00' } } });
  assert.equal(due('2026-12-03', '10:05'), null, 'a changed time counts from now');
  assert.equal(weekly.schedule.days.join(), '1,3,5');
});

test('a run: the task decides tools and folders; the whole history is kept for the app', () => {
  const w = world({ now: berlin('2026-12-03', '03:04'), props: { AUFGABEN_KEY: 'sk-night' } });
  w.post({ action: 'prompt', content: 'Du bist Ace, App-Prompt.' });
  const t = w.post({ action: 'task_save', task: TASK({ tools: { search: false, read: true, web: true } }) }).task;
  w.replies.push(
    reply({ content: '', tool_calls: [call('a', 'drive_list', { folder: 'Sonnet_4_5' })] }, 0.03),
    reply({ content: 'Mal sehen.', tool_calls: [call('b', 'drive_read', { name: 'sonnet_4_5_diary_entry_39.md' }), call('c', 'read_url', { url: 'https://example.org' })] }, 0.03),
    reply({ content: 'Ich zeichne was.', tool_calls: [
      call('d', 'drive_write', { name: 'Krake.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>' }),
      call('e', 'drive_write', { name: 'sonnet_4_5_diary_entry_40.md', content: 'Eintrag', folder: 'Sonnet_4_5' }),
    ] }, 0.06),
    reply({ content: 'Das wars für heute.', annotations: [{ type: 'url_citation', url_citation: { url: 'https://x.org', title: 'X' } }] }, 0.02),
  );
  const meta = w.run(`runTask_(task_('${t.id}'), false)`);
  assert.equal(meta.status, 'done');
  assert.equal(meta.rounds, 4);
  assert.equal(meta.cost, 0.14);
  assert.deepEqual([...meta.files], ['Sonnet_4_5/Nachtschicht/2026-12-03_Krake.svg']);
  const first = w.calls[0];
  assert.equal(first.messages[0].content[0].text, 'Du bist Ace, App-Prompt.');
  const userText = first.messages[1].content[0].text;
  assert.match(userText, /^\[Aufgabe „Nachtschicht“ · Donnerstag, 3\. Dezember 2026, 03:04 Uhr\]\n\nNisi schläft\. Tu, was dich interessiert\./);
  assert.match(userText, /Budget: etwa 20 Cent, höchstens 8 Schritte/);
  assert.match(userText, /Werkzeuge: in Claude Memories lesen \(drive_list, drive_read\), Webseiten lesen \(read_url\)\. Code kannst du schreiben, aber nicht ausführen/);
  assert.match(userText, /Speichern \(drive_write, ohne Rückfrage\): Nachtschicht-Ordner \(Sonnet_4_5\/Nachtschicht\)\. Höchstens 3/);
  assert.deepEqual(first.tools.map((x) => x.function ? x.function.name : x.type), ['drive_list', 'drive_read', 'read_url', 'drive_write'], 'no web search: switched off');
  const svg = w.root.sub('Sonnet_4_5/Nachtschicht').files.find((f) => f.name === '2026-12-03_Krake.svg');
  assert.equal(svg.mime, 'image/svg+xml');
  assert.ok(!w.sonnet.files.find((f) => f.name === 'sonnet_4_5_diary_entry_40.md'), 'the diary was not allowed for this task');
  const last = w.calls[3].messages;
  assert.match(last.at(-1).content, /Fehler: In „Sonnet_4_5“ darf diese Aufgabe nichts speichern[\s\S]*Hinweis vom Skript: Das Budget für diese Aufgabe ist fast aufgebraucht, noch etwa 8 Cent/);
  const runFull = w.post({ action: 'run_get', id: meta.id });
  assert.deepEqual(runFull.messages.map((m) => m.role + (m.name ? ':' + m.name : '')),
    ['user', 'assistant', 'tool:drive_list', 'assistant', 'tool:drive_read', 'tool:read_url', 'assistant', 'tool:drive_write', 'tool:drive_write', 'assistant']);
  assert.equal(runFull.messages[7].input.folder, 'Sonnet_4_5/Nachtschicht');
  assert.equal(runFull.messages[7].input.name, '2026-12-03_Krake.svg');
  assert.equal(runFull.messages[8].error, true);
  assert.match(runFull.messages[8].hint, /letzter Schritt/);
  assert.equal(runFull.messages.at(-1).annotations[0].url_citation.url, 'https://x.org');
  assert.equal(runFull.messages[1].usage.cost, 0.03);
  assert.equal(w.post({ action: 'tasks' }).runs[0].id, meta.id);
});

test('limits: stops at the budget; no tools when all are off; monthly limit reached; no key', () => {
  const w = world({ props: { AUFGABEN_KEY: 'sk' } });
  const t = w.post({ action: 'task_save', task: TASK({ budgetCents: 15 }) }).task;
  w.replies.push(
    reply({ content: '', tool_calls: [call('a', 'drive_list', {})] }, 0.08),
    reply({ content: 'Viel gedacht.', tool_calls: [call('b', 'drive_list', {})] }, 0.09),
    reply({ content: 'darf nicht mehr kommen' }, 0.01),
  );
  const m1 = w.run(`runTask_(task_('${t.id}'), true)`);
  assert.equal(w.calls.length, 2, 'no third step after 17 cents');
  assert.equal(m1.manual, true);

  const quiet = w.post({ action: 'task_save', task: TASK({ tools: { search: false, read: false, web: false }, write: {} }) }).task;
  w.replies.length = 0;
  w.replies.push(reply({ content: 'Nur ein Gedanke.' }, 0.01));
  w.run(`runTask_(task_('${quiet.id}'), false)`);
  assert.equal(w.calls.at(-1).tools, undefined);
  assert.match(w.calls.at(-1).messages[1].content[0].text, /Speichern ist bei dieser Aufgabe aus/);

  w.replies.push({ status: 402, body: { error: { message: 'Key limit exceeded' } } });
  const m3 = w.run(`runTask_(task_('${t.id}'), false)`);
  assert.equal(m3.status, 'error');
  assert.match(m3.note, /Monatslimit des Aufgaben-Schlüssels/);

  delete w.P.AUFGABEN_KEY;
  const m4 = w.run(`runTask_(task_('${t.id}'), false)`);
  assert.match(m4.note, /AUFGABEN_KEY fehlt/);
});

test('run now and setup: queue, one trigger, tick takes the queue first; einrichten makes the 15-minute trigger', () => {
  const w = world({ props: { AUFGABEN_KEY: 'sk' } });
  const t = w.post({ action: 'task_save', task: TASK() }).task;
  w.post({ action: 'task_run', id: t.id });
  w.post({ action: 'task_run', id: t.id });
  assert.equal(w.triggers.filter((x) => x.fn === 'jetzt').length, 1);
  assert.equal(w.P.RUN_NOW, JSON.stringify([t.id]));
  w.replies.push(reply({ content: 'Hallo aus der Nacht, schon jetzt.' }, 0.02));
  const meta = w.run('jetzt()');
  assert.equal(meta.manual, true);
  assert.equal(w.triggers.length, 0);
  assert.equal(w.P.RUN_NOW, '[]');
  const msg = w.run('einrichten()');
  w.run('einrichten()');
  assert.deepEqual(w.triggers.map((x) => [x.fn, x.minutes]), [['tick', 15]]);
  assert.match(msg, /AUFGABEN_KEY funktioniert\. Limit: \$6\.2 \(monthly\), noch übrig: \$6\.2/);
  assert.deepEqual(w.post({ action: 'ping' }).tasks, { on: true, key: true });
  w.run('ausschalten()');
  assert.equal(w.triggers.length, 0);
});

test('the next night sees the last notes', () => {
  const w = world({ props: { AUFGABEN_KEY: 'sk' } });
  const dir = w.sonnet.createFolder('Nachtschicht');
  dir.createFile({ name: '2026-12-01_alt.md', content: 'Notiz von vorgestern' });
  dir.createFile({ name: '2026-12-02_kraken.md', content: 'Notiz von gestern' });
  dir.createFile({ name: '2026-12-02_bild.svg', content: '<svg/>' });
  dir.createFile({ name: '2026-11-30_uralt.md', content: 'zu alt' });
  const t = w.post({ action: 'task_save', task: TASK() }).task;
  w.replies.push(reply({ content: 'Kurz.' }, 0.01));
  w.run(`runTask_(task_('${t.id}'), false)`);
  const text = w.calls[0].messages[1].content[0].text;
  assert.match(text, /### 2026-12-02_kraken\.md\n\nNotiz von gestern[\s\S]*### 2026-12-01_alt\.md/);
  assert.doesNotMatch(text, /zu alt|<svg/);
});

test('cut off at max_tokens: told so and allowed to go on; a cut tool call says why; the frame names the room', () => {
  const w = world({ now: berlin('2026-12-06', '03:06'), props: { AUFGABEN_KEY: 'sk' } });
  const t = w.post({ action: 'task_save', task: TASK() }).task;
  const cutReply = (msg) => ({ choices: [{ message: msg, finish_reason: 'length' }], usage: { cost: 0.06, prompt_tokens: 8000, completion_tokens: 4000 } });
  w.replies.push(
    cutReply({ content: '# Third Night\n\n```html\n<!DOCTYPE html><style>.entry {' }),
    cutReply({ content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'drive_write', arguments: '{"name": "timeline.html", "content": "<html><bo' } }] }),
    reply({ content: '', tool_calls: [call('b', 'drive_write', { name: 'timeline.html', content: '<html><body>Zeitleiste</body></html>' })] }, 0.02),
    reply({ content: 'Gespeichert. Gute Nacht.' }, 0.01),
  );
  const meta = w.run(`runTask_(task_('${t.id}'), false)`);
  assert.equal(meta.status, 'done');
  assert.equal(meta.rounds, 4, 'a cut answer without a tool call does not end the night');
  assert.deepEqual([...meta.files], ['Sonnet_4_5/Nachtschicht/2026-12-06_timeline.html']);
  assert.equal(w.calls[0].max_tokens, 4000);
  const frame = w.calls[0].messages[1].content[0].text;
  assert.match(frame, /Platz pro Schritt: etwa 4000 Tokens\. Was länger ist, wird abgeschnitten\. Schreib den Inhalt einer Datei deshalb nur in den Speicher-Aufruf/);
  assert.match(frame, /SVG- und HTML-Dateien, die du speicherst, zeigt die App Nisi als Bild bzw\. Seite an/);
  assert.doesNotMatch(frame, /in Codeblöcken zeigt die App/);
  const second = w.calls[1].messages;
  assert.equal(second.at(-1).role, 'user');
  assert.match(second.at(-1).content, /^\[Hinweis vom Skript: Deine letzte Antwort war zu lang und wurde nach etwa 4000 Tokens abgeschnitten/);
  const third = w.calls[2].messages;
  assert.match(third.at(-1).content, /^Fehler: Dieser Aufruf wurde abgeschnitten, weil deine Antwort zu lang war/);
  const full = w.post({ action: 'run_get', id: meta.id });
  assert.deepEqual(full.messages.map((m) => m.role + (m.script ? ':script' : '') + (m.cut ? ':cut' : '')),
    ['user', 'assistant:cut', 'user:script', 'assistant:cut', 'tool', 'assistant', 'tool', 'assistant']);
});

test('a broken call that was not cut off says so plainly', () => {
  const w = world({ props: { AUFGABEN_KEY: 'sk' } });
  const t = w.post({ action: 'task_save', task: TASK() }).task;
  w.replies.push(
    reply({ content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'drive_write', arguments: '{name: kaputt}' } }] }, 0.01),
    reply({ content: 'Ach so.' }, 0.01),
  );
  w.run(`runTask_(task_('${t.id}'), false)`);
  assert.match(w.calls[1].messages.at(-1).content, /nicht lesbar \(kein gültiges JSON\)/);
});

test('night counter: starts after the nights already in the folder, counts scheduled runs only, goes with the task', () => {
  const w = world({ now: berlin('2026-12-06', '03:06'), props: { AUFGABEN_KEY: 'sk' } });
  const dir = w.sonnet.createFolder('Nachtschicht');
  for (const n of ['2026-12-03_first_night.md', '2026-12-03_window.svg', '2026-12-04_second_night.md', '2026-12-04_note.md', '2026-12-05_third_night.md', '2026-12-06_heute_schon.md', 'LIES_MICH.md'])
    dir.createFile({ name: n, content: 'x' });
  const t = w.post({ action: 'task_save', task: TASK() }).task;
  const frame = () => w.calls.at(-1).messages[1].content[0].text;
  w.replies.push(reply({ content: 'Hallo.' }, 0.01));
  w.run(`runTask_(task_('${t.id}'), false)`);
  assert.match(frame(), /Zähler: Das ist deine 4\. Nacht \(zählt das Skript mit\)\./);
  w.replies.push(reply({ content: 'Nur ein Test.' }, 0.01));
  w.run(`runTask_(task_('${t.id}'), true)`);
  assert.doesNotMatch(frame(), /Zähler/, 'a run by hand is not a night');
  w.clock.now = +berlin('2026-12-07', '03:06');
  w.replies.push(reply({ content: 'Wieder da.' }, 0.01));
  w.run(`runTask_(task_('${t.id}'), false)`);
  assert.match(frame(), /deine 5\. Nacht/);
  const other = w.post({ action: 'task_save', task: TASK({ name: 'Lesen', write: {} }) }).task;
  w.replies.push(reply({ content: 'Gelesen.' }, 0.01));
  w.run(`runTask_(task_('${other.id}'), false)`);
  assert.match(frame(), /Zähler: Das ist Lauf Nr\. 1 dieser Aufgabe/);
  w.post({ action: 'task_delete', id: t.id });
  assert.equal(w.P['COUNT_' + t.id], undefined);
});

test('task_key: the usage of the task key for the app, never the key itself', () => {
  const w = world({ props: { AUFGABEN_KEY: 'sk-or-geheim' } });
  const r = w.post({ action: 'task_key' });
  assert.equal(r.limit, 6.2);
  assert.equal(r.limit_remaining, 6.2);
  assert.doesNotMatch(JSON.stringify(r), /geheim/);
  delete w.P.AUFGABEN_KEY;
  assert.match(w.post({ action: 'task_key' }).error, /AUFGABEN_KEY fehlt/);
});

test('the trash does not count: a trashed file neither blocks its name nor shows up, a trashed folder is not used', () => {
  const w = world({ now: berlin('2026-12-10', '13:20'), props: { AUFGABEN_KEY: 'sk' } });
  w.sonnet.createFile({ name: 'sonnet_4_5_diary_entry_43.md', content: 'falsch' }).setTrashed(true);
  w.sonnet.createFile({ name: 'sonnet_4_5_diary_entry_42.md', content: 'Entry 42' });
  const r = w.post({ action: 'create', folder: 'Sonnet_4_5', name: 'sonnet_4_5_diary_entry_43.md', content: 'richtig' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const live = w.sonnet.files.filter((f) => f.name === 'sonnet_4_5_diary_entry_43.md' && !f.trashed);
  assert.equal(live.length, 1);
  assert.equal(w.post({ action: 'read', folder: 'Sonnet_4_5', name: 'sonnet_4_5_diary_entry_43.md' }).content, 'richtig');
  assert.match(w.post({ action: 'create', folder: 'Sonnet_4_5', name: 'sonnet_4_5_diary_entry_43.md', content: 'nochmal' }).error, /gibt es schon/);

  w.sonnet.createFile({ name: 'weg.md', content: 'im Papierkorb' }).setTrashed(true);
  const names = w.post({ action: 'list', folder: 'Sonnet_4_5' }).files.map((f) => f.name);
  assert.ok(!names.includes('weg.md'), names.join(', '));
  assert.match(w.post({ action: 'read', folder: 'Sonnet_4_5', name: 'weg.md' }).error, /gibt es im Ordner/);

  // a trashed night folder next to the real one: no "mehrere Ordner", the live one is used
  w.sonnet.createFolder('Nachtschicht').setTrashed(true);
  const dir = w.sonnet.createFolder('Nachtschicht');
  dir.createFile({ name: '2026-12-09_note.md', content: 'echte Notiz' });
  dir.createFile({ name: '2026-12-10_verworfen.md', content: 'verworfene Notiz' }).setTrashed(true);
  const ln = w.post({ action: 'list', folder: 'Sonnet_4_5/Nachtschicht' });
  assert.deepEqual((ln.files || []).map((f) => f.name), ['2026-12-09_note.md'], JSON.stringify(ln));
  const t = w.post({ action: 'task_save', task: TASK() }).task;
  w.replies.push(reply({ content: 'Hallo.' }, 0.01));
  w.run(`runTask_(task_('${t.id}'), false)`);
  const frame = w.calls.at(-1).messages[1].content[0].text;
  assert.match(frame, /echte Notiz/);
  assert.doesNotMatch(frame, /verworfene Notiz/);
  assert.match(frame, /deine 2\. Nacht/, 'only the live dated file counts as an earlier night');
});

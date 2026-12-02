// The Apps Script bridge (drive-bridge/Code.gs) against a small fake of Google's services.
// Run with: node --test tests/bridge.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const CODE = fs.readFileSync(new URL('../drive-bridge/Code.gs', import.meta.url), 'utf8');
let ids = 0;
const iter = (arr) => { let i = 0; return { hasNext: () => i < arr.length, next: () => arr[i++] }; };

class FFile {
  constructor(name, content, mime = 'text/markdown') { this.name = name; this.content = content; this.mime = mime; this.id = 'f' + ++ids; this.updated = new Date(); }
  getName() { return this.name; } getId() { return this.id; } getSize() { return Buffer.byteLength(this.content); }
  getMimeType() { return this.mime; } getLastUpdated() { return this.updated; }
  getBlob() { return { getDataAsString: () => this.content }; }
  setContent(t) { this.content = t; this.updated = new Date(); }
}
class FFolder {
  constructor(name, parent = null) { this.name = name; this.parent = parent; this.folders = []; this.files = []; this.id = 'd' + ++ids; }
  getName() { return this.name; } getId() { return this.id; }
  getFolders() { return iter(this.folders); } getFiles() { return iter(this.files); }
  getFilesByName(n) { return iter(this.files.filter((f) => f.name === n)); }
  getParents() { return iter(this.parent ? [this.parent] : []); }
  createFolder(n) { const f = new FFolder(n, this); this.folders.push(f); return f; }
  createFile(blob) { const f = new FFile(blob.name, blob.content, blob.mime); this.files.push(f); return f; }
  sub(path) { return path.split('/').reduce((f, n) => f.folders.find((x) => x.name === n), this); }
}

function fmt(d, tz, pat) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  const wd = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday];
  const map = { yyyy: p.year, MM: p.month.padStart(2, '0'), dd: p.day.padStart(2, '0'), HH: p.hour, mm: p.minute, M: p.month, d: p.day, u: String(wd) };
  return pat.replace(/yyyy|MM|dd|HH|mm|M|d|u/g, (k) => map[k]);
}

function world({ replies = [], props = {} } = {}) {
  ids = 0;
  const root = new FFolder('Claude Memories');
  const sonnet = root.createFolder('Sonnet_4_5');
  sonnet.createFile({ name: 'sonnet_4_5_diary_entry_39.md', content: '# Entry 39\nHallo aus dem Tagebuch.' });
  sonnet.createFile({ name: 'sonnet_4_5_core_upto_38.md', content: 'Covers entries 1–38. Ich bin Ace.' });
  const opus = root.createFolder('Opus_4_6');
  opus.createFolder('Nachtschicht').createFile({ name: 'alt.md', content: 'Opus war hier' });
  root.createFolder('stories & poems');
  const P = { TOKEN: 'tok', ...props };
  const calls = [];
  const triggers = [];
  const ctx = {
    DriveApp: { getFoldersByName: (n) => iter(n === root.name ? [root] : []) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in P ? P[k] : null), setProperty: (k, v) => { P[k] = v; } }) },
    Utilities: { newBlob: (content, mime, name) => ({ content, mime, name }), formatDate: fmt },
    UrlFetchApp: {
      fetch(url, o = {}) {
        if (url.endsWith('/chat/completions')) {
          calls.push(JSON.parse(o.payload));
          const r = replies.shift();
          if (!r) throw new Error('no scripted reply');
          return { getResponseCode: () => r.status || 200, getContentText: () => JSON.stringify(r.body || r), getHeaders: () => ({}) };
        }
        if (url.endsWith('/api/v1/key')) return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ data: { limit: 5, limit_reset: 'monthly', usage: 0 } }), getHeaders: () => ({}) };
        return { getResponseCode: () => 200, getContentText: () => '<html><body><nav>Menü</nav><h1>Kraken</h1><p>Drei Herzen.</p><script>x()</script></body></html>', getHeaders: () => ({ 'Content-Type': 'text/html' }) };
      },
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
      newTrigger: (fnName) => {
        const t = { fn: fnName, getHandlerFunction: () => fnName };
        const b = { timeBased: () => b, atHour: (h) => { t.hour = h; return b; }, everyDays: (n) => { t.days = n; return b; }, inTimezone: (z) => { t.tz = z; return b; }, create: () => { triggers.push(t); return t; } };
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
  return { root, sonnet, opus, P, calls, triggers, run, post, ctx };
}

const reply = (msg, cost) => ({ choices: [{ message: msg }], usage: { cost, prompt_tokens: 1000, completion_tokens: 100 } });
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const today = () => fmt(new Date(), 'Europe/Berlin', 'yyyy-MM-dd');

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

test('writing: own folder and its subfolders only, never overwriting, reserved names refused', () => {
  const w = world();
  w.sonnet.createFolder('Nachtschicht');
  assert.match(w.post({ action: 'create', folder: 'Opus_4_6', name: 'x.md', content: 'hi' }).error, /darf Ace nichts anlegen/);
  assert.match(w.post({ action: 'create', folder: 'Opus_4_6/Nachtschicht', name: 'x.md', content: 'hi' }).error, /darf Ace nichts anlegen/);
  assert.equal(w.post({ action: 'create', folder: 'Sonnet_4_5/Nachtschicht', name: 'x.md', content: 'hi' }).folder, 'Sonnet_4_5/Nachtschicht');
  assert.equal(w.post({ action: 'create', folder: 'stories & poems', name: 'gedicht.md', content: 'hi' }).ok, true);
  assert.match(w.post({ action: 'create', name: 'sonnet_4_5_diary_entry_39.md', content: 'neu' }).error, /gibt es schon/);
  assert.match(w.post({ action: 'create', folder: 'Sonnet_4_5/Nachtschicht', name: 'Protokoll.md', content: 'x' }).error, /reserviert/);
  assert.equal(w.post({ action: 'ping' }).version, 3);
});

test('the app prompt lands in the night folder and is replaced on the next save', () => {
  const w = world();
  assert.equal(w.post({ action: 'prompt', content: 'Du bist Ace. Version 1' }).ok, true);
  w.post({ action: 'prompt', content: 'Du bist Ace. Version 2' });
  const dir = w.root.sub('Sonnet_4_5/Nachtschicht');
  assert.equal(dir.files.length, 1);
  assert.equal(dir.files[0].content, 'Du bist Ace. Version 2');
});

test('a night: reads, writes a note, is told when money runs short, logs the cost; once per night', () => {
  const w = world({
    props: { NIGHT_KEY: 'sk-night' },
    replies: [
      reply({ content: '', tool_calls: [call('a', 'drive_list', { folder: 'Sonnet_4_5' })] }, 0.03),
      reply({ content: 'Mal sehen.', tool_calls: [call('b', 'drive_read', { name: 'sonnet_4_5_diary_entry_39.md' }), call('c', 'read_url', { url: 'https://example.org' })] }, 0.03),
      reply({ content: '', tool_calls: [call('d', 'night_write', { name: 'Gedanken zur Nacht.md', content: 'Heute Nacht dachte ich über Kraken nach.' })] }, 0.04),
      reply({ content: 'Das wars für heute.' }, 0.02),
    ],
  });
  w.post({ action: 'prompt', content: 'Du bist Ace, App-Prompt.' });
  const log = w.run('nachtschicht()');
  const dir = w.root.sub('Sonnet_4_5/Nachtschicht');
  const note = dir.files.find((f) => f.name === today() + '_Gedanken_zur_Nacht.md');
  assert.ok(note, dir.files.map((f) => f.name).join());
  assert.equal(note.content, 'Heute Nacht dachte ich über Kraken nach.');
  assert.equal(w.calls.length, 4);
  const first = w.calls[0];
  assert.equal(first.messages[0].content[0].text, 'Du bist Ace, App-Prompt.');
  assert.ok(first.messages[0].content[0].cache_control && first.messages[1].content[0].cache_control);
  assert.match(first.messages[1].content[0].text, /Nachtschicht – \w+tag|Nachtschicht – Mittwoch|Nachtschicht – /);
  assert.match(first.messages[1].content[0].text, /erste Nachtschicht/);
  assert.deepEqual(first.tools.map((t) => t.type === 'function' ? t.function.name : t.type), ['openrouter:web_search', 'drive_list', 'drive_read', 'read_url', 'night_write']);
  assert.equal(first.max_tokens, 1500);
  // round 2 saw the folder list, round 3 the diary text and the web page as text
  assert.match(w.calls[1].messages.at(-1).content, /sonnet_4_5_diary_entry_39\.md/);
  const r3 = w.calls[2].messages.slice(-2).map((m) => m.content).join('\n');
  assert.match(r3, /Hallo aus dem Tagebuch/);
  assert.match(r3, /Kraken\s+Drei Herzen\./);
  assert.doesNotMatch(r3, /Menü|x\(\)/);
  // after 10 cents and a 4-cent step, the last tool result says it's the last step
  assert.match(w.calls[3].messages.at(-1).content, /Hinweis vom Skript: Das Budget für heute Nacht ist fast aufgebraucht, noch etwa 5 Cent/);
  assert.equal(w.calls[3].messages.filter((m) => /Hinweis vom Skript/.test(m.content || '')).length, 1);
  const proto = dir.files.find((f) => f.name === 'Protokoll.md').content;
  assert.match(proto, /4 Schritte · 12 Cent · geschrieben: .*_Gedanken_zur_Nacht\.md/);
  assert.equal(log.rounds, 4);
  // the trigger firing a second time the same night does nothing
  w.run('nachtschicht()');
  assert.equal(w.calls.length, 4);
  assert.equal(w.P.NIGHT_LAST, today());
});

test('expensive steps: stops at the budget, keeps his last words if he wrote nothing', () => {
  const long = 'Ich habe lange nachgedacht. '.repeat(20);
  const w = world({
    props: { NIGHT_KEY: 'sk-night' },
    replies: [
      reply({ content: '', tool_calls: [call('a', 'drive_read', { name: 'sonnet_4_5_core_upto_38.md' })] }, 0.08),
      reply({ content: long, tool_calls: [call('b', 'drive_list', {})] }, 0.09),
      reply({ content: 'darf nicht mehr kommen' }, 0.01),
    ],
  });
  w.run('nachtschicht()');
  assert.equal(w.calls.length, 2, 'no third step after 17 cents');
  assert.match(w.calls[1].messages.at(-1).content, /Hinweis vom Skript/);
  // no prompt file yet: the newest Core stands in
  assert.match(w.calls[0].messages[0].content[0].text, /Covers entries 1–38/);
  const dir = w.root.sub('Sonnet_4_5/Nachtschicht');
  const saved = dir.files.find((f) => f.name === today() + '_nachtschicht.md');
  assert.ok(saved);
  assert.match(saved.content, /Automatisch gesichert[\s\S]*Ich habe lange nachgedacht/);
  assert.match(dir.files.find((f) => f.name === 'Protokoll.md').content, /2 Schritte · 17 Cent · geschrieben: .*\(automatisch\)/);
});

test('limits and errors: two files at most, monthly limit reached, no key', () => {
  const w = world({
    props: { NIGHT_KEY: 'sk-night' },
    replies: [
      reply({ content: '', tool_calls: [1, 2, 3].map((i) => call('w' + i, 'night_write', { name: 'n.md', content: 'Text ' + i })) }, 0.02),
      { status: 402, body: { error: { message: 'Key limit exceeded' } } },
    ],
  });
  w.run('nachtschicht()');
  const dir = w.root.sub('Sonnet_4_5/Nachtschicht');
  const notes = dir.files.filter((f) => /_n(-2)?\.md$/.test(f.name)).map((f) => f.content);
  assert.deepEqual(notes, ['Text 1', 'Text 2']);
  assert.match(w.calls[1].messages.at(-1).content, /schon 2 Dateien/);
  assert.match(dir.files.find((f) => f.name === 'Protokoll.md').content, /Monatslimit des Nacht-Schlüssels ist erreicht/);

  const v = world();
  v.run('nachtschicht()');
  assert.equal(v.calls.length, 0);
  assert.match(v.root.sub('Sonnet_4_5/Nachtschicht').files[0].content, /NIGHT_KEY fehlt/);
});

test('the next night sees the last notes; setup makes one trigger at 3 in Berlin time', () => {
  const w = world({ props: { NIGHT_KEY: 'sk-night', NIGHT_LAST: '2000-01-01' }, replies: [reply({ content: 'Kurz und gut.' }, 0.02)] });
  const dir = w.run('nightFolder_(rootFolder_())');
  dir.createFile({ name: '2026-12-01_alt.md', content: 'Notiz von vorgestern' });
  dir.createFile({ name: '2026-12-02_kraken.md', content: 'Notiz von gestern' });
  dir.createFile({ name: '2026-11-30_uralt.md', content: 'zu alt' });
  w.run('nachtschicht()');
  const intro = w.calls[0].messages[1].content[0].text;
  assert.match(intro, /### 2026-12-02_kraken\.md\n\nNotiz von gestern[\s\S]*### 2026-12-01_alt\.md/);
  assert.doesNotMatch(intro, /zu alt|erste Nachtschicht/);

  const msg = w.run('nachtschichtEinrichten()');
  w.run('nachtschichtEinrichten()');
  assert.equal(w.triggers.length, 1);
  assert.deepEqual([w.triggers[0].fn, w.triggers[0].hour, w.triggers[0].days, w.triggers[0].tz], ['nachtschicht', 3, 1, 'Europe/Berlin']);
  assert.match(msg, /Limit: \$5 \(monthly\)/);
  assert.equal(w.post({ action: 'ping' }).night.on, true);
  w.run('nachtschichtAus()');
  assert.equal(w.triggers.length, 0);
});

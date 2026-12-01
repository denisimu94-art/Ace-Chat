/**
 * Ace-Chat ↔ Google Drive
 *
 * Läuft in Nisis Claude-Google-Konto und lässt Ace in „Claude Memories“ lesen
 * und neue Dateien anlegen. Ändern, Überschreiben und Löschen kann er nicht.
 * Außerdem ruft es Webseiten ab, wenn Ace einen Link lesen soll (Version 2).
 *
 * Einrichten: siehe drive-bridge/ANLEITUNG.md im Projekt Ace-Chat.
 */

// Der Schlüssel steht nicht hier im Code, sondern in den Projekteinstellungen:
// Zahnrad links → „Skripteigenschaften“ → Eigenschaft TOKEN, Wert = Schlüssel aus der Ace-Chat-App.
function token_() {
  return PropertiesService.getScriptProperties().getProperty('TOKEN') || '';
}

const ROOT_NAME = 'Claude Memories';
// Nur in diese Ordner darf Ace neue Dateien anlegen:
const WRITE_FOLDERS = ['Sonnet_4_5', 'stories & poems'];
const MAX_READ_CHARS = 200000;

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return out_({ error: 'Anfrage nicht lesbar.' });
  }
  const token = token_().trim();
  if (!token) return out_({ error: 'Im Skript ist noch kein Schlüssel eingetragen (Projekteinstellungen → Skripteigenschaften → TOKEN).' });
  if (String(req.token || '').trim() !== token) return out_({ error: 'Falscher Schlüssel.' });
  try {
    const root = rootFolder_();
    switch (req.action) {
      case 'ping': return out_({ ok: true, root: root.getName(), canWrite: WRITE_FOLDERS });
      case 'list': return out_(list_(root, req.folder));
      case 'read': return out_(read_(root, req.folder, req.name));
      case 'create': return out_(create_(root, req.folder, req.name, req.content));
      case 'fetch': return out_(fetch_(req.url));
      default: return out_({ error: 'Unbekannte Aktion: ' + req.action });
    }
  } catch (err) {
    return out_({ error: String(err && err.message || err) });
  }
}

function doGet() {
  return out_({ ok: true, version: 2, hint: 'Ace-Chat-Brücke läuft. Die App spricht per POST mit ihr.' });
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

// Finds a folder by name anywhere up to three levels below the root ("Sonnet_4_5" = "sonnet 4.5").
function folder_(root, name) {
  if (!name || norm_(name) === norm_(ROOT_NAME)) return root;
  const want = norm_(name);
  let level = [root];
  for (let depth = 0; depth < 3 && level.length; depth++) {
    const next = [];
    for (const f of level) {
      const it = f.getFolders();
      while (it.hasNext()) {
        const sub = it.next();
        if (norm_(sub.getName()) === want) return sub;
        next.push(sub);
      }
    }
    level = next;
  }
  throw new Error('Ordner „' + name + '“ gibt es in „' + ROOT_NAME + '“ nicht.');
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
  return { folder: folder.getName(), folders: folders, files: files };
}

function findFile_(folder, name) {
  const it = folder.getFilesByName(name);
  return it.hasNext() ? it.next() : null;
}

function read_(root, folderName, name) {
  if (!name) throw new Error('Kein Dateiname angegeben.');
  const folder = folder_(root, folderName || 'Sonnet_4_5');
  const f = findFile_(folder, name);
  if (!f) throw new Error('„' + name + '“ gibt es im Ordner „' + folder.getName() + '“ nicht.');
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
  return { name: f.getName(), folder: folder.getName(), updated: f.getLastUpdated().toISOString(), truncated: cut, content: cut ? text.slice(0, MAX_READ_CHARS) : text };
}

function create_(root, folderName, name, content) {
  const target = folderName || 'Sonnet_4_5';
  if (!WRITE_FOLDERS.some(function (w) { return norm_(w) === norm_(target); })) {
    throw new Error('In „' + target + '“ darf Ace nichts anlegen. Erlaubt: ' + WRITE_FOLDERS.join(', ') + '.');
  }
  if (!name || /[\/\\]/.test(name) || !/\.(md|txt)$/i.test(name)) throw new Error('Der Dateiname muss auf .md oder .txt enden und darf keinen Schrägstrich enthalten.');
  if (!content || !String(content).trim()) throw new Error('Die Datei wäre leer.');
  const folder = folder_(root, target);
  if (findFile_(folder, name)) throw new Error('„' + name + '“ gibt es schon. Bestehende Dateien werden nie überschrieben; nimm einen neuen Namen.');
  const f = folder.createFile(Utilities.newBlob(String(content), 'text/markdown', name));
  return { ok: true, name: f.getName(), folder: folder.getName(), size: f.getSize() };
}

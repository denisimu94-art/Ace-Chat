'use strict';
// Maschenwerk: crochet patterns (PDF or picture) with round counter, notes, scribbles and a row marker.
// Everything is stored on the phone in IndexedDB; the app works offline once it has been opened.
(() => {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const vibrate = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch { /* not supported */ } };
  const ls = {
    get(k, d) { try { const v = localStorage.getItem('mw-' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('mw-' + k, JSON.stringify(v)); } catch { /* ignore */ } },
  };

  // ---------- storage ----------
  let db = null;
  function openDB() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open('maschenwerk', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('projects', { keyPath: 'id' });
        r.result.createObjectStore('files', { keyPath: 'id' });
      };
      r.onsuccess = () => { db = r.result; resolve(); };
      r.onerror = () => reject(r.error);
    });
  }
  function store(name, mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(name, mode);
      const req = fn(tx.objectStore(name));
      tx.oncomplete = () => resolve(req && req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }
  const dbAll = (name) => store(name, 'readonly', (s) => s.getAll());
  const dbGet = (name, id) => store(name, 'readonly', (s) => s.get(id));
  const dbPut = (name, v) => store(name, 'readwrite', (s) => s.put(v));
  const dbDel = (name, id) => store(name, 'readwrite', (s) => s.delete(id));
  let persistAsked = false;
  function askPersist() {
    if (persistAsked) return;
    persistAsked = true;
    try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch { /* ignore */ }
  }

  const saveTimers = new Map();
  function save(p, delay = 400) {
    if (!p) return;
    p.updated = Date.now();
    clearTimeout(saveTimers.get(p.id));
    saveTimers.set(p.id, setTimeout(() => { saveTimers.delete(p.id); dbPut('projects', p).catch(() => toast('Gerade nicht gespeichert. Ist der Speicher voll?')); }, delay));
  }
  function flushSaves() {
    for (const [id, t] of saveTimers) {
      clearTimeout(t); saveTimers.delete(id);
      const p = projects.find((x) => x.id === id);
      if (p) dbPut('projects', p).catch(() => {});
    }
  }

  function newProject(file, kind) {
    const now = Date.now();
    return {
      id: uid(), name: file.name.replace(/\.[^/.]+$/, '') || 'Anleitung', fileName: file.name, size: file.size, kind, created: now, updated: now,
      count: 0, total: 0, count2: 0, count2Name: 'Wiederholung', count2Show: true, count2Open: true,
      tracker: '', entries: [], roundNotes: [], page: 1, timeMs: 0, draw: {}, marker: {}, markerOn: false,
    };
  }
  function fixProject(p) {   // older or imported data: fill in what's missing
    const d = newProject({ name: p.fileName || 'Anleitung', size: 0 }, p.kind || 'pdf');
    for (const k of Object.keys(d)) if (p[k] === undefined) p[k] = d[k];
    if (!Array.isArray(p.entries)) p.entries = [];
    if (!Array.isArray(p.roundNotes)) p.roundNotes = [];
    return p;
  }

  // ---------- small messages ----------
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 4000);
  }
  let snackUndo = null;
  function snack(text, undo) {
    $('snackText').textContent = text; snackUndo = undo; $('snack').classList.add('show');
    clearTimeout(snack.h); snack.h = setTimeout(() => { $('snack').classList.remove('show'); snackUndo = null; }, 4000);
  }
  $('snackUndo').onclick = () => { const u = snackUndo; snackUndo = null; $('snack').classList.remove('show'); if (u) u(); };

  const fmtDay = (ts) => {
    if (!ts) return '';
    const d = new Date(ts), n = new Date();
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(n) - day(d)) / 864e5);
    return diff === 0 ? 'heute' : diff === 1 ? 'gestern' : d.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' });
  };
  const fmtTime = (ms) => {
    const min = Math.floor((ms || 0) / 60000);
    if (min < 1) return 'unter 1 Min.';
    const h = Math.floor(min / 60), m = min % 60;
    return h ? `${h} Std.${m ? ' ' + m + ' Min.' : ''}` : `${m} Min.`;
  };

  // ---------- overview ----------
  let projects = [];
  let proj = null;

  function renderProjects() {
    const list = projects.slice().sort((a, b) => (b.updated || 0) - (a.updated || 0));
    $('projWrap').hidden = !list.length;
    $('welcome').hidden = !!list.length;
    $('projList').innerHTML = list.map((p) => {
      const meta = 'Runde ' + (p.count || 0) + (p.total ? ' von ' + p.total : '') + (p.kind === 'pdf' && p.page > 1 ? ' · Seite ' + p.page : '') +
        (p.timeMs >= 60000 ? ' · ' + fmtTime(p.timeMs) : '') + (p.updated ? ' · ' + fmtDay(p.updated) : '');
      return `<div class="proj"><button class="proj-open" type="button" data-id="${esc(p.id)}"><span class="proj-name">${esc(p.name)}</span><span class="proj-meta">${esc(meta)}</span></button>` +
        `<button class="proj-del" type="button" data-id="${esc(p.id)}" aria-label="Anleitung löschen">✕</button></div>`;
    }).join('');
  }
  $('projList').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.classList.contains('proj-open')) return openProject(b.dataset.id);
    if (b.classList.contains('confirm')) return deleteProject(b.dataset.id);
    b.classList.add('confirm'); b.textContent = 'Löschen?';
    setTimeout(() => { if (b.isConnected) { b.classList.remove('confirm'); b.textContent = '✕'; } }, 3000);
  });
  async function deleteProject(id) {
    projects = projects.filter((p) => p.id !== id);
    renderProjects();
    clearTimeout(saveTimers.get(id)); saveTimers.delete(id);
    try { await dbDel('projects', id); await dbDel('files', id); } catch { toast('Konnte nicht ganz gelöscht werden.'); }
  }

  const kindOf = (f) => {
    const n = (f.name || '').toLowerCase(), t = f.type || '';
    if (t === 'application/pdf' || n.endsWith('.pdf')) return 'pdf';
    if (t.startsWith('image/') || /\.(jpe?g|png|webp|gif)$/.test(n)) return 'image';
    return null;
  };
  $('fileInput').addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    const kind = kindOf(file);
    if (!kind) { toast('Bitte eine PDF oder ein Bild wählen.'); return; }
    let p = projects.find((x) => x.fileName === file.name && x.size === file.size);
    if (!p) { p = newProject(file, kind); projects.push(p); }
    try {
      await dbPut('files', { id: p.id, blob: file, type: file.type || (kind === 'pdf' ? 'application/pdf' : 'image/jpeg') });
      await dbPut('projects', p);
      askPersist();
    } catch { toast('Die Datei konnte nicht gespeichert werden. Ist der Speicher voll?'); }
    openProject(p.id);
  });

  // ---------- one pattern ----------
  let pdfDoc = null, totalPages = 0, loadToken = 0;
  let contentW = 0, contentH = 0;
  let objectUrl = null;

  async function openProject(id, fromStart) {
    const p = projects.find((x) => x.id === id); if (!p) return;
    proj = p;
    ls.set('open', p.id);
    $('home').classList.remove('active'); $('viewer').classList.add('active');
    if (!fromStart || !history.state) history.pushState({ mw: 'viewer' }, '');
    $('pName').textContent = p.name;
    $('trackerInput').value = p.tracker || '';
    roundDismissed = new Set();
    setDrawMode(false); closeNotes();
    renderCounter(); renderCounter2(); renderNotes(); renderRoundNotes(); updateMarkerBtn();
    resetZoom();
    showLoading();
    startTimer(); keepAwake();
    const tok = ++loadToken;
    let f = null;
    try { f = await dbGet('files', p.id); } catch { /* below */ }
    if (tok !== loadToken) return;
    if (!f || !f.blob) { $('pageHolder').innerHTML = '<div class="loading">Die Datei fehlt. Lade die Anleitung in der Übersicht nochmal hoch, dein Fortschritt bleibt.</div>'; return; }
    if (p.kind === 'pdf') {
      try {
        pdfDoc = await pdfjsLib.getDocument({ data: await f.blob.arrayBuffer() }).promise;
        if (tok !== loadToken) return;
        totalPages = pdfDoc.numPages;
        $('pageNav').hidden = totalPages < 2;
        await renderPage(clamp(p.page || 1, 1, totalPages));
      } catch { if (tok === loadToken) $('pageHolder').innerHTML = '<div class="loading">Die PDF konnte nicht geöffnet werden.</div>'; }
    } else {
      pdfDoc = null; totalPages = 1; $('pageNav').hidden = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(f.blob);
      const img = new Image();
      img.onload = () => { if (tok !== loadToken) return; $('pageHolder').innerHTML = ''; $('pageHolder').append(img); afterPage(1); };
      img.onerror = () => { $('pageHolder').innerHTML = '<div class="loading">Das Bild konnte nicht geöffnet werden.</div>'; };
      img.src = objectUrl;
    }
  }

  function showLoading() { $('pageHolder').innerHTML = '<div class="loading"><div class="spinner"></div>Wird geladen …</div>'; ctx.clearRect(0, 0, drawCanvas.width, drawCanvas.height); $('marker').hidden = true; }

  async function renderPage(num) {
    const tok = loadToken;
    const page = await pdfDoc.getPage(num);
    const cw = $('contentWrap').clientWidth || window.innerWidth;
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: (cw / base.width) * Math.min(3, (window.devicePixelRatio || 1) * 1.5) });
    const canvas = document.createElement('canvas');
    canvas.width = vp.width; canvas.height = vp.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    if (tok !== loadToken) return;
    $('pageHolder').innerHTML = '';
    $('pageHolder').append(canvas);
    $('pageInfo').textContent = num + ' / ' + totalPages;
    $('prevPage').disabled = num <= 1;
    $('nextPage').disabled = num >= totalPages;
    afterPage(num);
  }
  function afterPage(num) {
    if (proj.page !== num) { proj.page = num; save(proj); }
    requestAnimationFrame(() => { sizeOverlay(); redrawStrokes(); placeMarker(); updateBottom(); });
  }
  // Panels float just above the counters, whose height depends on the second counter.
  function updateBottom() {
    const bar = document.querySelector('.counter-bar').offsetHeight;
    const c2 = $('counter2').hidden ? 0 : $('counter2').offsetHeight;
    document.documentElement.style.setProperty('--bar', bar + 'px');
    document.documentElement.style.setProperty('--bottom', (bar + c2) + 'px');
  }
  $('prevPage').onclick = () => { if (proj && proj.page > 1) { resetZoom(); renderPage(proj.page - 1); } };
  $('nextPage').onclick = () => { if (proj && proj.page < totalPages) { resetZoom(); renderPage(proj.page + 1); } };

  function closeViewer() {
    flushTimer(); stopTimer(); letSleep(); flushSaves();
    loadToken++;
    proj = null; ls.set('open', null);
    setDrawMode(false); closeNotes();
    $('viewer').classList.remove('active'); $('home').classList.add('active');
    $('pageHolder').innerHTML = '';
    if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
    renderProjects();
  }
  $('btnBack').onclick = () => { if (history.state && history.state.mw === 'viewer') history.back(); else closeViewer(); };
  window.addEventListener('popstate', () => { if (proj) closeViewer(); });

  // header bar fold
  function applyFold(folded) {
    $('collapsible').classList.toggle('hidden', folded);
    $('mainHeader').classList.toggle('mini', folded);
    $('btnCollapse').textContent = folded ? '▼' : '▲';
    setTimeout(() => { sizeOverlay(); redrawStrokes(); }, 300);
  }
  $('btnCollapse').onclick = () => { const f = !ls.get('fold', false); ls.set('fold', f); applyFold(f); };

  // tracker
  $('trackerSave').onclick = () => {
    const v = $('trackerInput').value.trim(); if (!v || !proj) return;
    proj.tracker = v;
    proj.entries.unshift({ text: '📍 ' + v, ts: Date.now(), round: proj.count });
    renderNotes(); save(proj); toast('Gemerkt: ' + v);
  };
  $('trackerInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('trackerSave').click(); $('trackerInput').blur(); } });
  $('trackerInput').addEventListener('change', () => { if (proj) { proj.tracker = $('trackerInput').value.trim(); save(proj); } });

  // ---------- counters ----------
  function renderCounter() {
    const p = proj; if (!p) return;
    $('cNum').textContent = p.count;
    $('cDown').classList.toggle('off', p.count <= 0);
    $('cLabel').textContent = p.total ? 'Runde · von ' + p.total : 'Runde';
    $('progFill').style.width = p.total ? Math.min(100, Math.round((p.count / p.total) * 1000) / 10) + '%' : '0';
  }
  function setCount(n, how) {
    const p = proj; if (!p) return;
    const before = p.count;
    p.count = Math.max(0, n);
    renderCounter(); save(p);
    if (how === 'up') {
      vibrate(25);
      const num = $('cNum'); num.classList.remove('bump'); void num.offsetWidth; num.classList.add('bump');
      snack('Runde ' + p.count + (p.total ? ' von ' + p.total : ''), () => setCount(before, 'undo'));
      if (p.total && p.count === p.total) toast('Geschafft! Alle ' + p.total + ' Runden. 🎉');
    }
    checkRoundNotes(how === 'up');
    renderRoundNotes();
  }
  $('cUp').onclick = () => setCount(proj.count + 1, 'up');
  $('cDisplay').onclick = () => setCount(proj.count + 1, 'up');
  $('cDown').onclick = () => setCount(proj.count - 1, 'down');

  function renderCounter2() {
    const p = proj; if (!p) return;
    const show = p.count2Show !== false;
    const open = show && p.count2Open !== false;
    $('counter2').hidden = !open;
    $('c2Tab').hidden = !show || open;
    $('c2Name').textContent = p.count2Name || 'Wiederholung';
    $('c2Num').textContent = p.count2;
    $('c2Tab').textContent = (p.count2Name || 'Wiederholung') + ': ' + p.count2 + ' ▴';
    setTimeout(() => { sizeOverlay(); redrawStrokes(); placeMarker(); updateBottom(); }, 0);
  }
  $('c2Up').onclick = () => { proj.count2++; vibrate(15); renderCounter2(); save(proj); };
  $('c2Down').onclick = () => { if (proj.count2 > 0) { proj.count2--; renderCounter2(); save(proj); } };
  $('c2Reset').onclick = () => { const b = proj.count2; proj.count2 = 0; renderCounter2(); save(proj); if (b) snack((proj.count2Name || 'Zähler') + ' auf 0', () => { proj.count2 = b; renderCounter2(); save(proj); }); };
  $('c2Fold').onclick = () => { proj.count2Open = false; renderCounter2(); save(proj); };
  $('c2Tab').onclick = () => { proj.count2Open = true; renderCounter2(); save(proj); };
  $('c2Name').onclick = () => {
    const n = prompt('Wie soll der zweite Zähler heißen?', proj.count2Name || 'Wiederholung');
    if (n != null && n.trim()) { proj.count2Name = n.trim().slice(0, 30); renderCounter2(); save(proj); }
  };

  // ---------- notes ----------
  let notesOpen = false;
  function closeNotes() { notesOpen = false; $('notes').classList.remove('open'); $('notesToggle').classList.remove('on'); $('notesToggle').textContent = '+'; }
  $('notesToggle').onclick = () => {
    if (notesOpen) return closeNotes();
    notesOpen = true; $('notes').classList.add('open'); $('notesToggle').classList.add('on'); $('notesToggle').textContent = '✕';
    if (!$('rRound').value && proj) $('rRound').value = proj.count + 1;
  };
  for (const t of document.querySelectorAll('.tab')) {
    t.onclick = () => {
      for (const x of document.querySelectorAll('.tab')) x.classList.toggle('on', x === t);
      $('paneFree').hidden = t.dataset.tab !== 'free';
      $('paneRound').hidden = t.dataset.tab !== 'round';
    };
  }
  function addNote() {
    const v = $('nInput').value.trim(); if (!v || !proj) return;
    proj.entries.unshift({ text: v, ts: Date.now(), round: proj.count });
    $('nInput').value = ''; renderNotes(); save(proj);
  }
  $('nAdd').onclick = addNote;
  $('nInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addNote(); } });
  function renderNotes() {
    const es = proj ? proj.entries : [];
    $('nCount').textContent = es.length ? '(' + es.length + ')' : '';
    $('nList').innerHTML = es.length ? es.map((e, i) =>
      `<div class="note"><div class="note-meta"><span>${esc(e.ts ? new Date(e.ts).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : e.time || '')}</span>` +
      `<span>Runde ${esc(e.round)}<button class="note-del" type="button" data-i="${i}" aria-label="Notiz löschen">✕</button></span></div><div class="note-txt">${esc(e.text)}</div></div>`).join('')
      : '<div class="notes-empty">Noch keine Notizen.</div>';
  }
  $('nList').addEventListener('click', (e) => {
    const b = e.target.closest('.note-del'); if (!b) return;
    const [gone] = proj.entries.splice(+b.dataset.i, 1); renderNotes(); save(proj);
    snack('Notiz gelöscht', () => { proj.entries.splice(+b.dataset.i, 0, gone); renderNotes(); save(proj); });
  });

  function addRoundNote() {
    const r = parseInt($('rRound').value, 10), v = $('rInput').value.trim();
    if (!proj || !v) return;
    if (!(r >= 1)) { toast('Bitte eine Rundennummer eintragen.'); return; }
    proj.roundNotes.push({ id: uid(), round: r, text: v });
    proj.roundNotes.sort((a, b) => a.round - b.round);
    $('rInput').value = ''; renderRoundNotes(); save(proj);
    toast('Kommt bei Runde ' + r + '.');
    if (r === proj.count) checkRoundNotes(false);
  }
  $('rAdd').onclick = addRoundNote;
  $('rInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addRoundNote(); } });
  function renderRoundNotes() {
    const rs = proj ? proj.roundNotes : [];
    const c = proj ? proj.count : 0;
    $('rCount').textContent = rs.length ? '(' + rs.length + ')' : '';
    $('rList').innerHTML = rs.length ? rs.map((n) =>
      `<div class="note${n.round < c ? ' done' : n.round === c ? ' now' : ''}"><div class="note-meta"><span>Runde ${esc(n.round)}${n.round === c ? ' · jetzt' : ''}</span>` +
      `<button class="note-del" type="button" data-id="${esc(n.id)}" aria-label="Löschen">✕</button></div><div class="note-txt">${esc(n.text)}</div></div>`).join('')
      : '<div class="notes-empty">Noch nichts für bestimmte Runden.</div>';
  }
  $('rList').addEventListener('click', (e) => {
    const b = e.target.closest('.note-del'); if (!b) return;
    const i = proj.roundNotes.findIndex((n) => n.id === b.dataset.id); if (i < 0) return;
    const [gone] = proj.roundNotes.splice(i, 1); renderRoundNotes(); checkRoundNotes(false); save(proj);
    snack('Gelöscht', () => { proj.roundNotes.push(gone); proj.roundNotes.sort((a, b2) => a.round - b2.round); renderRoundNotes(); checkRoundNotes(false); save(proj); });
  });

  let roundDismissed = new Set();
  function checkRoundNotes(arrived) {
    const p = proj; if (!p) return;
    const now = p.roundNotes.filter((n) => n.round === p.count);
    if (!now.length || roundDismissed.has(p.count)) { $('roundBanner').hidden = true; return; }
    $('roundBannerText').textContent = 'Runde ' + p.count + ': ' + now.map((n) => n.text).join(' · ');
    const wasHidden = $('roundBanner').hidden;
    $('roundBanner').hidden = false;
    if (arrived && wasHidden) vibrate([40, 60, 40]);
  }
  $('roundBannerClose').onclick = () => { roundDismissed.add(proj.count); $('roundBanner').hidden = true; };

  // ---------- settings ----------
  $('settingsToggle').onclick = () => {
    const p = proj; if (!p) return;
    flushTimer();
    $('setName').value = p.name; $('setTotal').value = p.total || '';
    $('setC2').checked = p.count2Show !== false; $('setWake').checked = ls.get('wake', true);
    $('setTime').textContent = fmtTime(p.timeMs);
    $('settings').showModal();
  };
  $('settings').addEventListener('close', () => {
    const p = proj; if (!p) return;
    const name = $('setName').value.trim(); if (name) { p.name = name.slice(0, 80); $('pName').textContent = p.name; }
    p.total = Math.max(0, parseInt($('setTotal').value, 10) || 0);
    const show = $('setC2').checked;
    if (show !== (p.count2Show !== false)) { p.count2Show = show; if (show) p.count2Open = true; }
    ls.set('wake', $('setWake').checked);
    if ($('setWake').checked) keepAwake(); else letSleep();
    renderCounter(); renderCounter2(); save(p);
  });
  $('setReset').onclick = () => {
    const b = proj.count; $('settings').close(); setCount(0, 'reset');
    if (b) snack('Zähler auf 0', () => setCount(b, 'undo'));
  };

  // ---------- time per pattern (only while it's open and on screen) ----------
  let tStart = 0, tTick = 0;
  function startTimer() { stopTimer(); if (!document.hidden) tStart = Date.now(); tTick = setInterval(() => { flushTimer(); }, 30000); }
  function flushTimer() {
    if (!proj || !tStart) return;
    const now = Date.now();
    proj.timeMs = (proj.timeMs || 0) + Math.min(now - tStart, 5 * 60 * 1000);   // a frozen tab doesn't count hours
    tStart = document.hidden ? 0 : now;
    save(proj, 0);
  }
  function stopTimer() { clearInterval(tTick); tTick = 0; tStart = 0; }

  // ---------- screen stays on ----------
  let wakeLock = null;
  async function keepAwake() {
    if (!proj || !ls.get('wake', true) || document.hidden || wakeLock || !('wakeLock' in navigator)) return;
    try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } catch { wakeLock = null; }
  }
  function letSleep() { if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; } }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { flushTimer(); flushSaves(); }
    else if (proj) { tStart = Date.now(); keepAwake(); }
  });
  window.addEventListener('pagehide', () => { flushTimer(); flushSaves(); });

  // ---------- drawing ----------
  const drawCanvas = $('drawCanvas');
  const ctx = drawCanvas.getContext('2d');
  let drawMode = false, drawColor = '#e74c3c', drawSize = 2, isDrawing = false, cur = null, lastX = 0, lastY = 0, clearedBackup = null;
  const strokes = () => { if (!proj) return []; const k = String(proj.page || 1); return proj.draw[k] || (proj.draw[k] = []); };

  function sizeOverlay() {
    const el = $('pageHolder').querySelector('canvas, img');
    if (!el) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    if (!w || !h) return;
    contentW = w; contentH = h;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    drawCanvas.width = Math.round(w * dpr); drawCanvas.height = Math.round(h * dpr);
    drawCanvas.style.width = w + 'px'; drawCanvas.style.height = h + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', () => { if (proj) requestAnimationFrame(() => { sizeOverlay(); redrawStrokes(); placeMarker(); updateBottom(); }); });

  function setDrawMode(on) {
    drawMode = on;
    $('drawToggle').classList.toggle('on', on);
    drawCanvas.classList.toggle('active', on);
    $('drawToolbar').classList.toggle('show', on);
  }
  $('drawToggle').onclick = () => setDrawMode(!drawMode);
  for (const dot of document.querySelectorAll('.color-dot')) {
    dot.onclick = () => { for (const d of document.querySelectorAll('.color-dot')) d.classList.toggle('sel', d === dot); drawColor = dot.dataset.color; };
  }
  for (const dot of document.querySelectorAll('.size-dot')) {
    dot.onclick = () => { for (const d of document.querySelectorAll('.size-dot')) d.classList.toggle('sel', d === dot); drawSize = +dot.dataset.size; };
  }
  $('drawUndo').onclick = () => {
    const s = strokes();
    if (s.length) s.pop(); else if (clearedBackup) { s.push(...clearedBackup); clearedBackup = null; } else return;
    redrawStrokes(); save(proj);
  };
  $('drawClear').onclick = () => {
    const s = strokes(); if (!s.length) return;
    clearedBackup = s.slice(); s.length = 0; redrawStrokes(); save(proj);
    toast('Alles gelöscht. ↩ holt es zurück.');
  };
  const rnd = (v) => Math.round(v * 10000) / 10000;
  function drawPos(e) {
    const t = e.touches ? e.touches[0] : e;
    const r = drawCanvas.getBoundingClientRect();
    return { x: (t.clientX - r.left) * contentW / r.width, y: (t.clientY - r.top) * contentH / r.height };
  }
  function startStroke(pt) {
    if (!contentW) return;
    isDrawing = true;
    cur = { c: drawColor, s: rnd(drawSize / contentW), p: [rnd(pt.x / contentW), rnd(pt.y / contentW)] };
    lastX = pt.x; lastY = pt.y;
    ctx.strokeStyle = drawColor; ctx.lineWidth = drawSize; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(pt.x, pt.y); ctx.lineTo(pt.x + 0.01, pt.y); ctx.stroke();
  }
  function moveStroke(pt) {
    if (!cur || Math.hypot(pt.x - lastX, pt.y - lastY) < 1.2) return;
    ctx.beginPath(); ctx.moveTo(lastX, lastY); ctx.lineTo(pt.x, pt.y); ctx.stroke();
    cur.p.push(rnd(pt.x / contentW), rnd(pt.y / contentW));
    lastX = pt.x; lastY = pt.y;
  }
  function endStroke() {
    if (!isDrawing) return;
    isDrawing = false;
    if (cur) { strokes().push(cur); cur = null; clearedBackup = null; save(proj); }
  }
  function cancelStroke() { isDrawing = false; cur = null; redrawStrokes(); }
  drawCanvas.addEventListener('touchstart', (e) => { if (!drawMode || e.touches.length !== 1) return; e.preventDefault(); e.stopPropagation(); startStroke(drawPos(e)); }, { passive: false });
  drawCanvas.addEventListener('touchmove', (e) => {
    if (!isDrawing) return;
    if (e.touches.length !== 1) { cancelStroke(); return; }   // a second finger means zoom
    e.preventDefault(); e.stopPropagation(); moveStroke(drawPos(e));
  }, { passive: false });
  drawCanvas.addEventListener('touchend', endStroke);
  drawCanvas.addEventListener('mousedown', (e) => { if (drawMode) startStroke(drawPos(e)); });
  drawCanvas.addEventListener('mousemove', (e) => { if (isDrawing) moveStroke(drawPos(e)); });
  drawCanvas.addEventListener('mouseup', endStroke);
  drawCanvas.addEventListener('mouseleave', endStroke);
  function redrawStrokes() {
    ctx.clearRect(0, 0, contentW, contentH);
    if (!proj) return;
    const W = contentW;
    for (const s of strokes()) {
      const p = s && s.p; if (!Array.isArray(p) || p.length < 2) continue;
      ctx.beginPath(); ctx.strokeStyle = s.c; ctx.lineWidth = Math.max(0.5, (+s.s || 0) * W); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.moveTo(p[0] * W, p[1] * W);
      if (p.length === 2) ctx.lineTo(p[0] * W + 0.01, p[1] * W);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i] * W, p[i + 1] * W);
      ctx.stroke();
    }
  }

  // ---------- row marker ----------
  const marker = $('marker');
  function markerData(create) {
    const k = String(proj.page || 1);
    if (!proj.marker[k] && create) {
      const wrapH = $('contentWrap').clientHeight;
      const visTop = (-posY / zScale) / (contentH || 1);
      proj.marker[k] = { y: clamp(visTop + (wrapH * 0.35 / zScale) / (contentH || 1), 0, 0.95), h: 0.035 };
    }
    return proj.marker[k];
  }
  function placeMarker() {
    if (!proj || !proj.markerOn || !contentH) { marker.hidden = true; return; }
    const m = markerData(true);
    marker.hidden = false;
    marker.style.top = (m.y * contentH) + 'px';
    marker.style.height = Math.max(8, m.h * contentH) + 'px';
  }
  function updateMarkerBtn() { $('markerToggle').classList.toggle('on', !!(proj && proj.markerOn)); }
  $('markerToggle').onclick = () => {
    proj.markerOn = !proj.markerOn;
    if (proj.markerOn && drawMode) setDrawMode(false);
    updateMarkerBtn(); placeMarker(); save(proj);
    if (proj.markerOn && !ls.get('markerHint', false)) { ls.set('markerHint', true); toast('Ziehen verschiebt den Marker, der Griff rechts ändert die Höhe.'); }
  };
  let mDrag = null;
  marker.addEventListener('pointerdown', (e) => {
    if (drawMode) return;
    e.preventDefault(); e.stopPropagation();
    const m = markerData(true);
    mDrag = { id: e.pointerId, y0: e.clientY, start: { ...m }, resize: e.target === $('markerGrip') };
    try { marker.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
  });
  marker.addEventListener('pointermove', (e) => {
    if (!mDrag || e.pointerId !== mDrag.id) return;
    e.preventDefault();
    const d = (e.clientY - mDrag.y0) / zScale / contentH;
    const m = markerData(true);
    if (mDrag.resize) m.h = clamp(mDrag.start.h + d, 0.008, 0.4);
    else m.y = clamp(mDrag.start.y + d, 0, 1 - m.h);
    placeMarker();
  });
  const endMarker = (e) => { if (mDrag && e.pointerId === mDrag.id) { mDrag = null; save(proj); } };
  marker.addEventListener('pointerup', endMarker);
  marker.addEventListener('pointercancel', endMarker);

  // ---------- zoom and move (two fingers zoom, one finger moves when zoomed in) ----------
  let zScale = 1, posX = 0, posY = 0, lastDist = null, dragging = false, lastDrag = null, lastTap = 0;
  const wrap = $('contentWrap');
  function clampPan() {
    const ww = wrap.clientWidth, wh = wrap.clientHeight;
    const w = contentW * zScale, h = contentH * zScale;
    posX = w <= ww ? (ww - w) / 2 * (zScale < 1 ? 1 : 0) : clamp(posX, ww - w - 40, 40);
    posY = h <= wh ? 0 : clamp(posY, wh - h - 80, 40);
  }
  function applyZoom() { $('contentInner').style.transform = `translate(${posX}px,${posY}px) scale(${zScale})`; }
  function resetZoom() { zScale = 1; posX = 0; posY = 0; applyZoom(); }
  function showZoom() {
    const ind = $('zoomInd'); ind.textContent = Math.round(zScale * 100) + '%'; ind.classList.add('show');
    clearTimeout(showZoom.h); showZoom.h = setTimeout(() => ind.classList.remove('show'), 900);
  }
  const fromMarker = (e) => !!(e.target && e.target.closest && e.target.closest('#marker'));
  wrap.addEventListener('touchstart', (e) => {
    if (fromMarker(e) && e.touches.length === 1) return;
    if (drawMode && e.touches.length === 1) return;
    if (e.touches.length === 2) {
      e.preventDefault();
      lastDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      dragging = false;
    } else if (e.touches.length === 1) {
      dragging = true; lastDrag = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }
  }, { passive: false });
  wrap.addEventListener('touchmove', (e) => {
    if (mDrag) return;
    if (e.touches.length === 2 && lastDist) {
      e.preventDefault();
      const dist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      const ns = clamp(zScale * (dist / lastDist), 0.8, 6);
      const r = wrap.getBoundingClientRect();
      const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left, cy = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top;
      posX = cx - (cx - posX) * (ns / zScale); posY = cy - (cy - posY) * (ns / zScale);
      zScale = ns; lastDist = dist;
      applyZoom(); showZoom();
    } else if (e.touches.length === 1 && dragging && !drawMode) {
      e.preventDefault();
      posX += e.touches[0].clientX - lastDrag.x; posY += e.touches[0].clientY - lastDrag.y;
      lastDrag = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      clampPan(); applyZoom();
    }
  }, { passive: false });
  wrap.addEventListener('touchend', (e) => {
    if (e.touches.length < 2) lastDist = null;
    if (e.touches.length === 0) { dragging = false; lastDrag = null; }
    if (zScale < 1) { zScale = 1; posX = 0; posY = 0; }
    clampPan(); applyZoom();
    if (drawMode || fromMarker(e) || e.touches.length !== 0 || e.changedTouches.length !== 1) return;
    const now = Date.now();
    if (now - lastTap < 300) {
      if (zScale > 1) resetZoom();
      else {
        const r = wrap.getBoundingClientRect(), t = e.changedTouches[0];
        const cx = t.clientX - r.left, cy = t.clientY - r.top;
        zScale = 2.5; posX = cx - cx * 2.5; posY = cy - (cy - posY) * 2.5; clampPan(); applyZoom();
      }
      showZoom(); lastTap = 0;
    } else lastTap = now;
  });
  wrap.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const r = wrap.getBoundingClientRect(), cx = e.clientX - r.left, cy = e.clientY - r.top;
      const ns = clamp(zScale * (e.deltaY > 0 ? 0.9 : 1.1), 1, 6);
      posX = cx - (cx - posX) * (ns / zScale); posY = cy - (cy - posY) * (ns / zScale); zScale = ns; showZoom();
    } else { posY -= e.deltaY; posX -= e.deltaX; }
    clampPan(); applyZoom();
  }, { passive: false });

  // ---------- backup ----------
  const blobToDataUrl = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
  $('btnExport').onclick = async () => {
    flushSaves();
    try {
      const files = {};
      for (const f of await dbAll('files')) files[f.id] = { type: f.type, data: await blobToDataUrl(f.blob) };
      const data = { app: 'maschenwerk', version: 1, exportedAt: new Date().toISOString(), projects: await dbAll('projects'), files };
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
      a.download = 'maschenwerk-sicherung-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast(data.projects.length + (data.projects.length === 1 ? ' Anleitung gesichert.' : ' Anleitungen gesichert.') + ' Die Datei liegt in deinen Downloads.');
    } catch { toast('Die Sicherung hat nicht geklappt.'); }
  };
  $('importFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data.app !== 'maschenwerk' || !Array.isArray(data.projects)) throw new Error('keine Sicherung');
      for (const p of data.projects) {
        if (!p || !p.id) continue;
        await dbPut('projects', fixProject(p));
        const file = data.files && data.files[p.id];
        if (file && file.data) await dbPut('files', { id: p.id, type: file.type, blob: await (await fetch(file.data)).blob() });
      }
      projects = (await dbAll('projects')).map(fixProject);
      renderProjects(); askPersist();
      toast(data.projects.length + (data.projects.length === 1 ? ' Anleitung geladen.' : ' Anleitungen geladen.'));
    } catch { toast('Das ist keine Maschenwerk-Sicherung, oder sie ist beschädigt.'); }
  });

  // ---------- start ----------
  const ctxReady = (async () => {
    try { await openDB(); projects = (await dbAll('projects')).map(fixProject); }
    catch { toast('Der Speicher auf diesem Handy ist gerade nicht erreichbar.'); projects = []; }
    renderProjects();
    applyFold(ls.get('fold', false));
    const open = ls.get('open', null);
    if (open && projects.some((p) => p.id === open)) openProject(open, true);
  })();
  window.__mw = { ready: ctxReady, get proj() { return proj; } };   // for tests

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();

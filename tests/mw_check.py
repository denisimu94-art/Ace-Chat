"""Maschenwerk in a phone-sized browser: upload, counters with undo, second counter folding, round notes,
notes, scribbles, row marker, pages, everything kept after a reload, backup and restore, offline start.
Run from the repo root: python3 tests/mw_check.py"""
import json, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path('/tmp/ace-ui'); OUT.mkdir(exist_ok=True)
PDF = '/tmp/mw/rentier.pdf'
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8780', '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)
URL = 'http://localhost:8780/maschenwerk/'
WAKE = "window.__wake = 0; Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => { window.__wake++; return { release: async () => {}, addEventListener() {} }; } } }); navigator.vibrate = () => true;"
errors, fails = [], []
def check(name, ok, detail=''):
    print(('OK   ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    if not ok: fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 820}, device_scale_factor=2, accept_downloads=True)
    ctx.add_init_script(WAKE)
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(URL); pg.wait_for_selector('#home.active')
    pg.screenshot(path=str(OUT / 'mw_home_empty.png'))
    pg.set_input_files('#fileInput', PDF)
    pg.wait_for_selector('#pageHolder canvas', timeout=15000); pg.wait_for_timeout(500)
    check('pdf opens on page 1 of 2', pg.inner_text('#pageInfo') == '1 / 2' and pg.is_visible('#pageNav'))
    check('screen kept on', pg.evaluate('window.__wake') >= 1)
    proj = lambda: pg.evaluate('JSON.parse(JSON.stringify(window.__mw.proj))')

    for _ in range(3): pg.click('#cUp')
    check('counter 3', pg.inner_text('#cNum') == '3')
    check('undo offered', 'Runde 3' in pg.inner_text('#snack') and pg.locator('#snack.show').count() == 1)
    pg.click('#snackUndo'); check('undo goes back to 2', pg.inner_text('#cNum') == '2')
    pg.click('#cDisplay'); check('tapping the number counts too', pg.inner_text('#cNum') == '3')

    pg.click('#settingsToggle'); pg.fill('#setTotal', '10'); pg.click('#settings .set-done'); pg.wait_for_timeout(100)
    check('total shown with progress', 'von 10' in pg.inner_text('#cLabel').lower() and pg.evaluate("document.getElementById('progFill').style.width") == '30%')

    pg.click('#c2Up'); pg.click('#c2Up')
    check('second counter', pg.inner_text('#c2Num') == '2')
    pg.click('#c2Fold'); pg.wait_for_timeout(100)
    check('second counter folds to a tab with its value', not pg.is_visible('#counter2') and pg.inner_text('#c2Tab') == 'Wiederholung: 2 ▴')
    pg.click('#c2Tab'); check('and opens again', pg.is_visible('#counter2'))

    pg.click('#notesToggle'); pg.click('.tab[data-tab=round]')
    check('round note suggests the next round', pg.input_value('#rRound') == '4')
    pg.fill('#rInput', 'Farbwechsel zu Orange'); pg.click('#rAdd')
    pg.click('.tab[data-tab=free]'); pg.fill('#nInput', 'Fester Anschlag'); pg.press('#nInput', 'Enter')
    check('free note listed with its round', 'Fester Anschlag' in pg.inner_text('#nList') and 'Runde 3' in pg.inner_text('#nList'))
    pg.click('#notesToggle')
    pg.click('#cUp'); pg.wait_for_timeout(100)
    check('round note pops up at round 4', pg.is_visible('#roundBanner') and 'Farbwechsel zu Orange' in pg.inner_text('#roundBanner'))
    pg.screenshot(path=str(OUT / 'mw_viewer.png'))
    pg.click('#roundBannerClose'); check('banner can be closed', not pg.is_visible('#roundBanner'))

    pg.fill('#trackerInput', 'Geweih links'); pg.click('#trackerSave')
    check('position remembered as a note', proj()['tracker'] == 'Geweih links' and proj()['entries'][0]['text'] == '📍 Geweih links')

    pg.click('#drawToggle')
    box = pg.locator('#drawCanvas').bounding_box()
    pg.mouse.move(box['x'] + 60, box['y'] + 150); pg.mouse.down(); pg.mouse.move(box['x'] + 200, box['y'] + 190, steps=8); pg.mouse.up()
    check('scribble saved for page 1', len(proj()['draw'].get('1', [])) == 1)
    pg.click('#drawUndo'); check('scribble undo', len(proj()['draw'].get('1', [])) == 0)
    pg.mouse.move(box['x'] + 60, box['y'] + 250); pg.mouse.down(); pg.mouse.move(box['x'] + 220, box['y'] + 260, steps=8); pg.mouse.up()
    pg.click('#drawToggle')

    pg.click('#markerToggle'); pg.wait_for_timeout(100)
    check('marker shown', pg.is_visible('#marker'))
    y0 = proj()['marker']['1']['y']
    mb = pg.locator('#marker').bounding_box()
    pg.mouse.move(mb['x'] + 150, mb['y'] + mb['height'] / 2); pg.mouse.down(); pg.mouse.move(mb['x'] + 150, mb['y'] + mb['height'] / 2 + 60, steps=6); pg.mouse.up()
    y1 = proj()['marker']['1']['y']
    check('marker moves down when dragged', y1 > y0 + 0.02, (y0, y1))
    gb = pg.locator('#markerGrip').bounding_box(); h0 = proj()['marker']['1']['h']
    pg.mouse.move(gb['x'] + 10, gb['y'] + 10); pg.mouse.down(); pg.mouse.move(gb['x'] + 10, gb['y'] + 40, steps=5); pg.mouse.up()
    check('grip makes it taller', proj()['marker']['1']['h'] > h0, (h0, proj()['marker']['1']['h']))
    pg.screenshot(path=str(OUT / 'mw_marker.png'))

    pg.click('#nextPage'); pg.wait_for_function("document.getElementById('pageInfo').textContent === '2 / 2'")
    pg.wait_for_timeout(600)

    pg.reload(); pg.wait_for_selector('#viewer.active'); pg.wait_for_selector('#pageHolder canvas', timeout=15000); pg.wait_for_timeout(500)
    pr = proj()
    check('after reload: same pattern, page 2, everything kept',
          pg.inner_text('#pageInfo') == '2 / 2' and pr['count'] == 4 and pr['count2'] == 2 and pr['total'] == 10 and len(pr['entries']) == 2
          and len(pr['roundNotes']) == 1 and len(pr['draw']['1']) == 1 and pr['markerOn'] is True, json.dumps({k: pr[k] for k in ('count', 'count2', 'page', 'total')}))
    pg.click('#prevPage'); pg.wait_for_function("document.getElementById('pageInfo').textContent === '1 / 2'"); pg.wait_for_timeout(500)
    check('scribble and marker back on page 1', pg.evaluate("(() => { const c = document.getElementById('drawCanvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; })()") and pg.is_visible('#marker'))

    pg.click('#btnBack'); pg.wait_for_selector('#home.active')
    meta = pg.inner_text('#projList')
    check('overview lists it with round and page', 'rentier' in meta and 'Runde 4 von 10' in meta, meta)
    pg.screenshot(path=str(OUT / 'mw_home.png'))
    with pg.expect_download() as dl: pg.click('#btnExport')
    path = dl.value.path(); data = json.loads(pathlib.Path(path).read_text())
    check('backup holds project and pdf', len(data['projects']) == 1 and list(data['files'].values())[0]['data'].startswith('data:application/pdf;base64,'))

    # a fresh phone: restore
    ctx2 = b.new_context(viewport={'width': 390, 'height': 820}); ctx2.add_init_script(WAKE)
    pg2 = ctx2.new_page(); pg2.on('pageerror', lambda e: errors.append(str(e)))
    pg2.goto(URL); pg2.wait_for_selector('#home.active')
    pg2.set_input_files('#importFile', path); pg2.wait_for_timeout(800)
    check('restore lists the project', 'Runde 4 von 10' in pg2.inner_text('#projList'))
    pg2.click('.proj-open'); pg2.wait_for_selector('#pageHolder canvas', timeout=15000)
    check('restored pdf opens', pg2.inner_text('#cNum') == '4')
    ctx2.close()

    # offline: the app starts from the worker's copy
    pg.wait_for_timeout(500)
    ctx.set_offline(True)
    pg.reload(); pg.wait_for_selector('#home.active', timeout=10000)
    check('starts offline', pg.inner_text('.logo-title') == 'Maschenwerk' and 'rentier' in pg.inner_text('#projList'))
    pg.click('.proj-open'); pg.wait_for_selector('#pageHolder canvas', timeout=15000)
    check('pattern opens offline', True)
    ctx.set_offline(False)
    check('no page errors', not errors, errors)
    b.close()
srv.terminate()
sys.exit(1 if fails else 0)

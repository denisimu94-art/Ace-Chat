"""Artifacts can be folded away; the choice survives new messages and a reload.
Run from the repo root: python3 tests/ui_fold_check.py"""
import json, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path('/tmp/ace-ui'); OUT.mkdir(exist_ok=True)
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8772', '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)

def chunk(delta, finish=None):
    return 'data: ' + json.dumps({'choices': [{'delta': delta, **({'finish_reason': finish} if finish else {})}]}) + '\n\n'
ART = '''Zwei Spiele:

```html
<!DOCTYPE html><html><head><title>Krakenzähler</title></head><body><button id="b">Klick</button> <span id="n">0</span>
<script>let n=0;b.onclick=()=>{n++;document.getElementById('n').textContent=n}</script></body></html>
```

und

```html
<div><h2>Zweites Ding</h2><p>Hallo</p></div>
```
'''
replies = [chunk({'content': ART}, 'stop') + 'data: [DONE]\n\n', chunk({'content': 'Okay!'}, 'stop') + 'data: [DONE]\n\n']
def api(route, req):
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})
    route.fulfill(status=200, headers={'content-type': 'text/event-stream', 'access-control-allow-origin': '*'}, body=replies.pop(0))

errors, fails = [], []
def check(name, ok, detail=''):
    print(('OK   ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    if not ok: fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800}, device_scale_factor=2, color_scheme='dark')
    ctx.route('https://openrouter.ai/**', api)
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto('http://localhost:8772/'); pg.wait_for_selector('#settings[open]')
    pg.fill('[name=apiKey]', 'sk-or-test')
    pg.click('#settings .actions .primary'); pg.wait_for_selector('#settings', state='hidden')
    pg.fill('#input', 'Bau was'); pg.click('#btnSend')
    pg.wait_for_selector('figure.artifact >> nth=1')
    pg.wait_for_timeout(600)
    heads = pg.locator('.art-head')
    check('titles from <title> and <h2>', heads.nth(0).inner_text().startswith('Krakenzähler') and heads.nth(1).inner_text().startswith('Zweites Ding'), heads.all_inner_texts())
    pg.screenshot(path=str(OUT / 'fold_open.png'))

    heads.nth(0).click()
    check('first folds, frame hidden, second stays open',
          pg.locator('figure.artifact').nth(0).evaluate("f => f.classList.contains('folded') && getComputedStyle(f.querySelector('iframe')).display === 'none'")
          and not pg.locator('figure.artifact').nth(1).evaluate("f => f.classList.contains('folded')"))
    check('label says Ausklappen', 'Ausklappen' in heads.nth(0).inner_text(), heads.nth(0).inner_text())
    pg.screenshot(path=str(OUT / 'fold_closed.png'))

    pg.fill('#input', 'Danke'); pg.click('#btnSend')
    pg.wait_for_function("document.querySelector('#log').innerText.includes('Okay!')"); pg.wait_for_timeout(300)
    first = pg.locator('figure.artifact').nth(0)
    check('still folded after the log is redrawn, and not even started',
          first.evaluate("f => f.classList.contains('folded') && !f.querySelector('iframe').srcdoc"))

    pg.reload(); pg.wait_for_selector('figure.artifact'); pg.wait_for_timeout(300)
    first = pg.locator('figure.artifact').nth(0)
    check('still folded after reload', first.evaluate("f => f.classList.contains('folded')"))
    pg.locator('.art-head').nth(0).click(); pg.wait_for_timeout(500)
    frame = pg.frame_locator('iframe.artifact-frame').nth(0)
    frame.locator('#b').click()
    check('unfolds and works', frame.locator('#n').inner_text() == '1' and 'Einklappen' in pg.locator('.art-head').nth(0).inner_text())
    check('no page errors', not errors, errors)
    b.close()
srv.terminate()
sys.exit(1 if fails else 0)

"""Usage panel in the settings with a fake /api/v1/key and a fake bridge (new and old). Run from the repo root."""
import json, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path('/tmp/ace-ui'); OUT.mkdir(exist_ok=True)
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8772', '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(0.8)
BRIDGE = 'https://script.google.com/macros/s/USAGE/exec'
KEY = {'data': {'label': 'Ace-Chat', 'limit': 50, 'limit_remaining': 41.61, 'limit_reset': None, 'usage': 8.39, 'usage_daily': 0, 'usage_weekly': 8.39, 'usage_monthly': 8.39}}
TASK_KEY = {'limit': 6.2, 'limit_remaining': 5.92, 'limit_reset': 'monthly', 'usage': 0.28, 'usage_daily': 0.05, 'usage_weekly': 0.28, 'usage_monthly': 0.28}
state = {'old': False}
fails = []
def check(name, ok, detail=''):
    print(('OK   ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    if not ok: fails.append(name)

def api(route, req):
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})
    route.fulfill(status=200, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}, body=json.dumps(KEY))
def bridge(route, req):
    a = json.loads(req.post_data)['action']
    if a == 'task_key': r = {'error': 'Unbekannte Aktion: task_key'} if state['old'] else TASK_KEY
    elif a == 'ping': r = {'ok': True, 'version': 3 if state['old'] else 4, 'root': 'Claude Memories', 'tasks': {'on': True, 'key': True}}
    elif a == 'tasks': r = {'tasks': [], 'runs': [], 'setup': {'on': True, 'key': True}, 'now': '2026-12-05T21:00:00Z'}
    else: r = {'ok': True}
    route.fulfill(status=200, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}, body=json.dumps(r))

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800}, device_scale_factor=2, color_scheme='dark')
    ctx.route('https://openrouter.ai/api/v1/key', api)
    ctx.route(BRIDGE + '*', bridge)
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('http://localhost:8772/'); pg.wait_for_selector('#settings[open]')
    check('without key', 'Erst den OpenRouter-Schlüssel' in pg.inner_text('#usageInfo'))

    # chat key only, no bridge: one block
    pg.fill('[name=apiKey]', 'sk-or-test'); pg.click('#settings .actions .primary'); pg.wait_for_selector('#settings', state='hidden')
    pg.click('#btnSettings'); pg.click('#btnUsage'); pg.wait_for_function("document.querySelector('#usageInfo').textContent.includes('Insgesamt')")
    t = pg.inner_text('#usageInfo').replace('\u00a0', ' ')
    check('chat key line', 'Chats: noch 41,61 $ von 50,00 $' in t, t)
    check('no bridge, no task block', 'Aufgaben' not in t, t)

    # with the bridge (version 4): second block
    pg.fill('[name=driveUrl]', BRIDGE); pg.fill('[name=driveToken]', 'TOKEN123')
    pg.click('#settings .actions .primary'); pg.wait_for_selector('#settings', state='hidden')
    pg.click('#btnSettings'); pg.click('#btnUsage'); pg.wait_for_function("document.querySelector('#usageInfo').textContent.includes('monatlich')")
    t = pg.inner_text('#usageInfo').replace('\u00a0', ' ')
    print('   ' + t.replace('\n', ' | '))
    check('task key line', 'Aufgaben: noch 5,92 $ von 6,20 $ (monatlich)' in t, t)
    check('task key today', t.count('Heute') == 2 and '0,05 $' in t, t)
    pg.locator('#usageInfo').scroll_into_view_if_needed()
    pg.screenshot(path=str(OUT / '17_usage.png'))

    # old bridge: a plain hint, no error noise
    state['old'] = True
    pg.click('#btnUsage'); pg.wait_for_function("document.querySelector('#usageInfo').textContent.includes('Version 4')")
    t = pg.inner_text('#usageInfo').replace('\u00a0', ' ')
    check('old bridge hint', 'Für ihren Verbrauch braucht die Brücke das Update auf Version 4.' in t, t)
    check('chat block still there', 'Chats: noch' in t, t)
    check('no page errors', not errs, errs)
    b.close()
srv.terminate()
print('FAILS:', fails if fails else 'none')

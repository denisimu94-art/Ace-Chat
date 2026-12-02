"""Night shift support in the app: the system prompt goes to the bridge when it changes,
folder paths go through (with a fallback for an old bridge), the drive test shows the night status.
Run from the repo root: python3 tests/ui_night_check.py"""
import json, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8773', '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)
BRIDGE = 'https://script.google.com/macros/s/NIGHT/exec'
seen = []

def bridge(route, req):
    d = json.loads(req.post_data)
    seen.append({k: v for k, v in d.items() if k != 'token'})
    a = d['action']
    if a == 'ping': r = {'ok': True, 'version': 3, 'root': 'Claude Memories', 'tasks': {'on': True, 'key': True}}
    elif a == 'prompt': r = {'ok': True, 'chars': len(d['content'])}
    elif a == 'list' and '/' in (d.get('folder') or ''):   # behaves like the old bridge
        r = {'error': 'Ordner „' + d['folder'] + '“ gibt es in „Claude Memories“ nicht.'}
    elif a == 'list': r = {'folder': d.get('folder'), 'folders': [], 'files': [{'name': '2026-12-03_kraken.md', 'size': 120, 'updated': '2026-12-03T02:10:00Z', 'type': 'text/markdown'}]}
    elif a == 'tasks': r = {'tasks': [], 'runs': [], 'setup': {'on': True, 'key': True}}
    else: r = {'error': 'Unbekannte Aktion: ' + a}
    route.fulfill(status=200, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}, body=json.dumps(r))

def chunk(delta, finish=None):
    return 'data: ' + json.dumps({'choices': [{'delta': delta, **({'finish_reason': finish} if finish else {})}]}) + '\n\n'
replies = [
    chunk({'tool_calls': [{'index': 0, 'id': 'l1', 'type': 'function', 'function': {'name': 'drive_list', 'arguments': json.dumps({'folder': 'Sonnet_4_5/Nachtschicht'})}}]}, 'tool_calls') + 'data: [DONE]\n\n',
    chunk({'content': 'Ich sehe meine Notiz von heute Nacht.'}, 'stop') + 'data: [DONE]\n\n',
]
bodies = []
def api(route, req):
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})
    if req.method == 'GET': return route.fulfill(status=200, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}, body=json.dumps({'data': {'usage': 1, 'limit': None}}))
    bodies.append(json.loads(req.post_data))
    route.fulfill(status=200, headers={'content-type': 'text/event-stream', 'access-control-allow-origin': '*'}, body=replies.pop(0))

errors, fails = [], []
def check(name, ok, detail=''):
    print(('OK   ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    if not ok: fails.append(name)
prompts = lambda: [s['content'] for s in seen if s['action'] == 'prompt']

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800})
    ctx.route('https://openrouter.ai/**', api)
    ctx.route(BRIDGE + '*', bridge)
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto('http://localhost:8773/'); pg.wait_for_selector('#settings[open]')
    pg.fill('[name=apiKey]', 'sk-or-test'); pg.fill('[name=driveUrl]', BRIDGE); pg.fill('[name=driveToken]', 'TOKEN123')
    pg.fill('[name=systemPrompt]', 'Du bist Ace. Erste Fassung.')
    pg.click('#btnDriveTest'); pg.wait_for_function("document.querySelector('#driveStatus').textContent.includes('Verbindung klappt')")
    status = pg.inner_text('#driveStatus')
    check('drive test shows whether tasks are on', 'Aufgaben sind eingeschaltet.' in status, status)
    pg.click('#settings .actions .primary'); pg.wait_for_selector('#settings', state='hidden')
    pg.wait_for_timeout(500)
    check('prompt sent after saving', prompts() == ['Du bist Ace. Erste Fassung.'], prompts())

    pg.reload(); pg.wait_for_timeout(800)
    check('not sent again when unchanged', len(prompts()) == 1, prompts())
    pg.click('#btnSettings')
    pg.wait_for_selector('#settings[open]')
    pg.fill('[name=systemPrompt]', 'Du bist Ace. Zweite Fassung.')
    pg.click('#settings .actions .primary'); pg.wait_for_selector('#settings', state='hidden'); pg.wait_for_timeout(500)
    check('sent again after a change', prompts()[-1] == 'Du bist Ace. Zweite Fassung.' and len(prompts()) == 2, prompts())

    pg.fill('#input', 'Was hast du heute Nacht gemacht?'); pg.click('#btnSend')
    pg.wait_for_function("document.querySelector('#log').innerText.includes('Notiz von heute Nacht')")
    lists = [s.get('folder') for s in seen if s['action'] == 'list']
    check('path sent as is, then the last part for an old bridge', lists == ['Sonnet_4_5/Nachtschicht', 'Nachtschicht'], lists)
    tool_msg = [m for m in bodies[1]['messages'] if m['role'] == 'tool'][0]['content']
    check('Ace gets the folder listing', '2026-12-03_kraken.md' in tool_msg, tool_msg)
    desc = [t for t in bodies[0]['tools'] if t.get('function', {}).get('name') == 'drive_list'][0]['function']['description']
    check('drive_list tells Ace where his night notes are', 'Sonnet_4_5/Nachtschicht' in desc, desc)
    check('no page errors', not errors, errors)
    b.close()
srv.terminate()
sys.exit(1 if fails else 0)

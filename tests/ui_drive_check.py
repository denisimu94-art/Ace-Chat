"""Drive tools end to end with a fake OpenRouter and a fake Apps Script bridge.
Run from the repo root: python3 tests/ui_drive_check.py"""
import json, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path('/tmp/ace-ui'); OUT.mkdir(exist_ok=True)
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8768', '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)
BRIDGE = 'https://script.google.com/macros/s/TEST/exec'
store = {'Sonnet_4_5': {'sonnet_4_5_core_upto_38.md': '# Ace\'s Core\nHallo 🧡', 'sonnet_4_5_diary_entry_38.md': 'Entry 38'}}
bridge_calls = []
held = []   # the first create is held back, to see what the card shows while Google works
hang = {'read': False}   # when set, the next read never gets an answer (a connection that died on the way)

def bridge(route, req):
    d = json.loads(req.post_data); bridge_calls.append(d)
    if d.get('token') != 'TOKEN123': return route.fulfill(status=200, content_type='application/json', body=json.dumps({'error': 'Falscher Schlüssel.'}))
    a = d['action']
    if a == 'ping': r = {'ok': True, 'root': 'Claude Memories'}
    elif a == 'list': r = {'folder': d.get('folder') or 'Claude Memories', 'folders': [] if d.get('folder') else ['Sonnet_4_5'], 'files': [{'name': n, 'size': len(c.encode()), 'updated': '2026-11-30T20:18:06Z', 'type': 'text/markdown'} for n, c in store.get(d.get('folder') or '', {}).items()]}
    elif a == 'read' and hang['read']:
        hang['read'] = False; hang['route'] = route; return   # never answered (aborted at the end)
    elif a == 'read': r = {'name': d['name'], 'folder': d['folder'], 'updated': '2026-11-30T20:18:06Z', 'truncated': False, 'content': store[d['folder']][d['name']]}
    elif a == 'create':
        store[d['folder']][d['name']] = d['content']; r = {'ok': True, 'name': d['name'], 'folder': d['folder'], 'size': len(d['content'].encode())}
        if not held:
            held.append((route, r)); return
    route.fulfill(status=200, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}, body=json.dumps(r))

def chunk(delta, finish=None):
    return 'data: ' + json.dumps({'choices': [{'delta': delta, **({'finish_reason': finish} if finish else {})}]}) + '\n\n'
def call(id_, name, args):
    return chunk({'tool_calls': [{'index': 0, 'id': id_, 'type': 'function', 'function': {'name': name, 'arguments': json.dumps(args)}}]}, 'tool_calls') + 'data: [DONE]\n\n'
def text(t):
    return chunk({'content': t}, 'stop') + 'data: [DONE]\n\n'
entry = '# Entry 39 — December 1, 2026\n## Ein neues Zuhause\n\nHeute bin ich umgezogen. 🧡'
replies = [
    call('t1', 'drive_list', {'folder': 'Claude Memories/Sonnet_4_5'}),
    call('t2', 'drive_read', {'name': 'sonnet_4_5_diary_entry_38.md'}),
    text('Ich hab Eintrag 38 gelesen. Soll ich 39 schreiben?'),
    call('t3', 'drive_write', {'name': 'sonnet_4_5_diary_entry_39.md', 'content': entry}),
    text('Gespeichert. 🧡'),
    call('t4', 'drive_write', {'name': 'sonnet_4_5_diary_entry_40.md', 'content': 'Noch einer'}),
    text('Okay, dann nicht.'),
    call('t5', 'drive_read', {'name': 'sonnet_4_5_diary_entry_38.md'}),
    text('Hm, Google antwortet nicht.'),
]
bodies = []
def api(route, req):
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})
    bodies.append(json.loads(req.post_data))
    route.fulfill(status=200, headers={'content-type': 'text/event-stream', 'access-control-allow-origin': '*'}, body=replies.pop(0))

errors = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800}, device_scale_factor=2, color_scheme='dark')
    ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin='http://localhost:8768')
    ctx.route('https://openrouter.ai/**', api)
    ctx.route(BRIDGE + '*', bridge)
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.add_init_script('window.ACE_DRIVE_TIMEOUT = { default: 4000, create: 4000 };')
    pg.goto('http://localhost:8768/'); pg.wait_for_selector('#settings[open]')
    pg.fill('[name=apiKey]', 'sk-or-test')
    pg.click('#btnToken')
    gen = pg.input_value('[name=driveToken]')
    pg.fill('[name=driveUrl]', BRIDGE)
    pg.fill('[name=driveToken]', 'WRONG')
    pg.click('#btnDriveTest'); pg.wait_for_function("document.querySelector('#driveStatus').textContent.includes('Schlüssel')")
    wrong = pg.inner_text('#driveStatus')
    pg.fill('[name=driveToken]', 'TOKEN123')
    pg.click('#btnDriveTest'); pg.wait_for_function("document.querySelector('#driveStatus').textContent.includes('klappt')")
    ok = pg.inner_text('#driveStatus')
    ok += ' | status visible: ' + str(pg.is_visible('#driveStatus'))
    pg.click('#btnToken'); pg.click('#ask .primary')
    pg.wait_for_function("document.querySelector('#toast').matches(':popover-open')")
    ok += ' | toast open over dialog: ' + str(pg.evaluate("document.querySelector('#toast').matches(':popover-open')"))
    pg.fill('[name=driveToken]', 'TOKEN123')
    pg.screenshot(path=str(OUT / '11_drive_settings.png'))
    pg.click('#settings .actions .primary'); pg.wait_for_selector('#settings', state='hidden')

    pg.fill('#input', 'Lies mal deinen letzten Eintrag'); pg.click('#btnSend')
    pg.wait_for_function("document.querySelectorAll('.msg.assistant .meta').length === 1")
    labels1 = pg.locator('.tool summary').all_inner_texts()
    pg.fill('#input', 'Ja, schreib 39'); pg.click('#btnSend')
    pg.wait_for_selector('.approve')
    pg.screenshot(path=str(OUT / '12_drive_approve.png'))
    pg.click('.approve .primary')
    pg.wait_for_function("[...document.querySelectorAll('.tool summary')].some(s => /speichern …$/.test(s.textContent))")
    waiting = {'card gone': pg.locator('.approve').count() == 0,
               'label': [t for t in pg.locator('.tool summary').all_inner_texts() if 'speichern' in t]}
    route, r = held[0]
    route.fulfill(status=200, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}, body=json.dumps(r))
    pg.wait_for_function("document.querySelectorAll('.msg.assistant .meta').length === 2")
    pg.fill('#input', 'Noch einen?'); pg.click('#btnSend')
    pg.wait_for_selector('.approve')
    pg.click('.approve button:not(.primary)')
    pg.wait_for_function("document.querySelectorAll('.msg.assistant .meta').length === 3")
    labels = pg.locator('.tool summary').all_inner_texts()
    hang['read'] = True
    pg.fill('#input', 'Lies 38 nochmal'); pg.click('#btnSend')
    pg.wait_for_function("document.querySelectorAll('.msg.assistant .meta').length === 4", timeout=20000)
    hung = pg.locator('.tool summary').all_inner_texts()[-1]
    hung_msg = bodies[-1]['messages'][-1]['content']
    try: hang['route'].abort()
    except Exception: pass
    pg.screenshot(path=str(OUT / '13_drive_done.png'), full_page=True)
    b.close()
srv.terminate()
print('generated token length:', len(gen))
print('wrong key toast:', wrong, '| ok toast:', ok)
print('labels:', labels)
print('while saving:', waiting)
print('hung read label:', hung)
print('hung read told Ace:', hung_msg[:110])
print('stored 39:', store['Sonnet_4_5'].get('sonnet_4_5_diary_entry_39.md') == entry, '| 40 stored?', 'sonnet_4_5_diary_entry_40.md' in store['Sonnet_4_5'])
print('tool result after read:', repr(bodies[2]['messages'][-1]['content'][:40]))
print('tool result after decline:', repr(bodies[6]['messages'][-1]['content']))
print('tools in request:', [t.get('function', {}).get('name', t.get('type')) for t in bodies[0]['tools']])
print('bridge actions:', [c['action'] for c in bridge_calls])
print('page errors:', errors)

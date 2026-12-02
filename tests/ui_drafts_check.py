"""Text typed into the box stays with its chat: switching chats swaps it, a reload keeps it, sending clears it.
Run from the repo root: python3 tests/ui_drafts_check.py"""
import json, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8775', '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)
def api(route, req):
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})
    if req.method == 'GET': return route.fulfill(status=200, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}, body='{"data":{}}')
    body = 'data: ' + json.dumps({'choices': [{'delta': {'content': 'Hallo!'}, 'finish_reason': 'stop'}]}) + '\n\ndata: [DONE]\n\n'
    route.fulfill(status=200, headers={'content-type': 'text/event-stream', 'access-control-allow-origin': '*'}, body=body)
errors, fails = [], []
def check(name, ok, detail=''):
    print(('OK   ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    if not ok: fails.append(name)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800})
    ctx.route('https://openrouter.ai/**', api)
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto('http://localhost:8775/'); pg.wait_for_selector('#settings[open]')
    pg.fill('[name=apiKey]', 'sk-or-test'); pg.click('#settings .actions .primary'); pg.wait_for_selector('#settings', state='hidden')
    # chat A gets a message so it has a title, then a half-typed draft
    pg.fill('#input', 'Erste Nachricht'); pg.click('#btnSend'); pg.wait_for_function("document.querySelector('#log').innerText.includes('Hallo!')")
    pg.fill('#input', 'Halb getippt in A')
    pg.click('#btnChats'); pg.click('#btnNew'); pg.wait_for_timeout(200)
    check('new chat starts empty', pg.input_value('#input') == '', pg.input_value('#input'))
    pg.fill('#input', 'Etwas für B')
    pg.click('#btnChats'); pg.locator('#chatList .open', has_text='Erste Nachricht').click(); pg.wait_for_timeout(200)
    check('back in A: its draft is there', pg.input_value('#input') == 'Halb getippt in A', pg.input_value('#input'))
    pg.reload(); pg.wait_for_timeout(600)
    check('after reload: still there', pg.input_value('#input') == 'Halb getippt in A', pg.input_value('#input'))
    pg.click('#btnSend'); pg.wait_for_timeout(600)
    check('sending clears it', pg.input_value('#input') == '')
    pg.click('#btnChats'); pg.locator('#chatList .open', has_text='Neuer Chat').click(); pg.wait_for_timeout(200)
    check('B kept its own draft', pg.input_value('#input') == 'Etwas für B', pg.input_value('#input'))
    pg.click('#btnChats'); pg.locator('#chatList .open', has_text='Erste Nachricht').click(); pg.wait_for_timeout(200)
    check('A stays empty after sending', pg.input_value('#input') == '', pg.input_value('#input'))
    check('no page errors', not errors, errors)
    b.close()
srv.terminate()
sys.exit(1 if fails else 0)

"""End-to-end check in headless Chrome with a fake OpenRouter.
Run from the repo root: python3 tests/ui_check.py  (serves the folder on localhost:8765)"""
import json, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path('/tmp/ace-ui'); OUT.mkdir(exist_ok=True)
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8765', '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)

bodies = []
replies = []   # queue of (status, sse_text or json)

def sse(text, usage, provider='Amazon Bedrock', sources=None):
    out = ': OPENROUTER PROCESSING\n\n'
    half = len(text) // 2
    for i, part in enumerate([text[:half], text[half:]]):
        delta = {'content': part}
        if i == 1 and sources:
            delta['annotations'] = [{'type': 'url_citation', 'url_citation': {'url': u, 'title': t}} for u, t in sources]
        out += 'data: ' + json.dumps({'id': 'gen-1', 'provider': provider, 'model': 'anthropic/claude-sonnet-4.5', 'choices': [{'delta': delta}]}) + '\n\n'
    out += 'data: ' + json.dumps({'id': 'gen-1', 'choices': [{'delta': {}, 'finish_reason': 'stop'}]}) + '\n\n'
    out += 'data: ' + json.dumps({'id': 'gen-1', 'choices': [], 'usage': usage}) + '\n\n'
    out += 'data: [DONE]\n\n'
    return out

def handle(route, request):
    if request.method == 'OPTIONS':
        return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST'})
    bodies.append(json.loads(request.post_data))
    status, payload = replies.pop(0)
    if status == 200:
        route.fulfill(status=200, headers={'content-type': 'text/event-stream', 'access-control-allow-origin': '*'}, body=payload)
    else:
        route.fulfill(status=status, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}, body=json.dumps(payload))

def usage(prompt, read, write, cost):
    return {'prompt_tokens': prompt, 'completion_tokens': 120, 'cost': cost, 'prompt_tokens_details': {'cached_tokens': read, 'cache_write_tokens': write}}

errors = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800}, device_scale_factor=2, color_scheme='dark', locale='de-DE')
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
    page.route('https://openrouter.ai/**', handle)
    page.goto('http://localhost:8765/')
    page.wait_for_selector('#settings[open]')
    page.screenshot(path=str(OUT / '1_settings.png'))
    page.fill('[name=apiKey]', 'sk-or-test')
    page.fill('[name=systemPrompt]', 'Du bist Ace. ' * 200)
    page.click('#settings .actions .primary')
    page.wait_for_selector('#settings', state='hidden')
    page.screenshot(path=str(OUT / '2_empty.png'))

    replies.append((200, sse('Hey Nisi! 🧡 **Schön**, dich zu sehen.\n\nWie geht es dir heute?', usage(2400, 0, 2300, 0.0142))))
    page.fill('#input', 'Hallo Ace, das ist unsere neue App!')
    page.click('#btnSend')
    page.wait_for_selector('.msg.assistant .meta')
    replies.append((200, sse('Ich hab nachgeschaut. Laut der Seite ist es so.', usage(2600, 2300, 250, 0.0031), sources=[('https://example.org/a', 'Beispielquelle')])))
    page.fill('#input', 'Kannst du was nachschauen?')
    page.click('#btnSend')
    page.wait_for_function("document.querySelectorAll('.msg.assistant .meta').length === 2")
    page.screenshot(path=str(OUT / '3_chat.png'))
    status = page.inner_text('.status')
    meta = page.inner_text('.msg.assistant:last-of-type .meta')

    # error path
    replies.append((402, {'error': {'message': 'Insufficient credits', 'code': 402}}))
    page.fill('#input', 'Noch eine Frage')
    page.click('#btnSend')
    page.wait_for_selector('.err')
    err_text = page.inner_text('.err')
    page.screenshot(path=str(OUT / '4_error.png'))
    replies.append((200, sse('Jetzt klappt es.', usage(2800, 2550, 200, 0.002))))
    page.click('text=Nochmal versuchen')
    page.wait_for_function("!document.querySelector('.err')")

    # handover
    replies.append((200, sse('Übergabe: Wir haben die App eingeweiht.', usage(3000, 2700, 100, 0.002))))
    page.click('#chatTitle')
    page.click('#chatMenu button[value=summary]')
    page.wait_for_selector('.divider details')
    replies.append((200, sse('Weiter geht es frisch.', usage(2600, 0, 2500, 0.01))))
    page.fill('#input', 'Und jetzt?')
    page.click('#btnSend')
    page.wait_for_function("document.querySelectorAll('.msg.assistant .meta').length >= 4")
    page.screenshot(path=str(OUT / '5_handover.png'), full_page=True)

    page.click('#btnChats'); page.wait_for_selector('#drawer:not([hidden])')
    page.screenshot(path=str(OUT / '6_drawer.png'))
    page.click('#scrim', position={'x': 375, 'y': 400})

    # reload: chat must still be there
    page.reload(); page.wait_for_selector('.msg.user')
    n_after_reload = page.locator('.msg').count()

    light = b.new_context(viewport={'width': 390, 'height': 800}, device_scale_factor=2, color_scheme='light')
    lp = light.new_page(); lp.route('https://openrouter.ai/**', handle)
    lp.goto('http://localhost:8765/'); lp.wait_for_selector('#settings[open]'); lp.click('#settings .actions button[value=cancel]')
    lp.screenshot(path=str(OUT / '7_light.png'))
    b.close()
srv.terminate()

first, second, failed, retry, handover, after = bodies
def marks(body):
    return [(i, j, part['cache_control']) for i, m in enumerate(body['messages']) for j, part in enumerate(m['content']) if 'cache_control' in part]
print('requests:', len(bodies))
print('first body marks:', marks(first), 'session', first['session_id'][:8], 'tools', first.get('tools'))
print('second body roles:', [m['role'] for m in second['messages']], 'marks', [(i, j) for i, j, _ in marks(second)])
print('retry roles:', [m['role'] for m in retry['messages']])
print('handover last user:', handover['messages'][-1]['content'][0]['text'][:60])
print('after handover roles:', [m['role'] for m in after['messages']], '| system has handover:', 'Übergabe: Wir haben' in after['messages'][0]['content'][0]['text'])
print('status line:', status.replace('\n', ' | '))
print('meta line:', meta.replace('\n', ' | '))
print('error text:', err_text)
print('messages after reload:', n_after_reload)
print('page errors:', errors)

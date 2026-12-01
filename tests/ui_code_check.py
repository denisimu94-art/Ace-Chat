"""Check the code-run loop in headless Chrome: fake OpenRouter asks for run_python, real Pyodide runs it.
Needs Pyodide unpacked locally:  npm pack pyodide@0.26.4 && tar xzf pyodide-0.26.4.tgz  (into PYO below)
Run from the repo root: python3 tests/ui_code_check.py"""
import json, subprocess, sys, time, pathlib, mimetypes
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
PYO = pathlib.Path('/tmp/pyo/package')
OUT = pathlib.Path('/tmp/ace-ui'); OUT.mkdir(exist_ok=True)
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8766', '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)

bodies, replies = [], []

def chunk(delta, finish=None, usage=None):
    j = {'id': 'gen-x', 'provider': 'Amazon Bedrock', 'model': 'anthropic/claude-sonnet-4.5', 'choices': [{'delta': delta, **({'finish_reason': finish} if finish else {})}]}
    if usage: j = {'id': 'gen-x', 'choices': [], 'usage': usage}
    return 'data: ' + json.dumps(j) + '\n\n'

U = lambda c: {'prompt_tokens': 5000, 'completion_tokens': 80, 'cost': c, 'prompt_tokens_details': {'cached_tokens': 4700, 'cache_write_tokens': 100}}
code = 'import math\ntotal = sum(i * i for i in range(10))\nprint("Summe:", total)\nround(math.pi, 4)'
args = json.dumps({'code': code})
replies.append(''.join([
    chunk({'content': 'Ich rechne kurz nach.'}),
    chunk({'tool_calls': [{'index': 0, 'id': 'toolu_01', 'type': 'function', 'function': {'name': 'run_python', 'arguments': ''}}]}),
    chunk({'tool_calls': [{'index': 0, 'function': {'arguments': args[:20]}}]}),
    chunk({'tool_calls': [{'index': 0, 'function': {'arguments': args[20:]}}]}, finish='tool_calls'),
    chunk(None, usage=U(0.004)), 'data: [DONE]\n\n']))
replies.append(''.join([chunk({'content': 'Die Summe ist **285**, und π ist ungefähr 3,1416.'}, finish='stop'), chunk(None, usage=U(0.003)), 'data: [DONE]\n\n']))
code2 = 'print(total * 2)\nraise ValueError("absichtlich")'
replies.append(''.join([
    chunk({'tool_calls': [{'index': 0, 'id': 'toolu_02', 'type': 'function', 'function': {'name': 'run_python', 'arguments': json.dumps({'code': code2})}}]}, finish='tool_calls'),
    chunk(None, usage=U(0.002)), 'data: [DONE]\n\n']))
replies.append(''.join([chunk({'content': 'Da kam ein Fehler, wie geplant.'}, finish='stop'), chunk(None, usage=U(0.002)), 'data: [DONE]\n\n']))

def api(route, request):
    if request.method == 'OPTIONS':
        return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})
    bodies.append(json.loads(request.post_data))
    route.fulfill(status=200, headers={'content-type': 'text/event-stream', 'access-control-allow-origin': '*'}, body=replies.pop(0))

def cdn(route, request):
    name = request.url.split('/full/')[-1].split('?')[0]
    f = PYO / name
    if not f.exists():
        return route.fulfill(status=404, body='missing ' + name)
    ctype = 'application/wasm' if name.endswith('.wasm') else (mimetypes.guess_type(name)[0] or 'application/octet-stream')
    route.fulfill(status=200, headers={'content-type': ctype, 'access-control-allow-origin': '*'}, body=f.read_bytes())

errors = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800}, device_scale_factor=2, color_scheme='dark')
    ctx.route('https://openrouter.ai/**', api)
    ctx.route('https://cdn.jsdelivr.net/pyodide/**', cdn)
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto('http://localhost:8766/')
    page.wait_for_selector('#settings[open]')
    page.fill('[name=apiKey]', 'sk-or-test')
    page.click('#settings .actions .primary')
    page.wait_for_selector('#settings', state='hidden')
    page.fill('#input', 'Rechne mal die Quadratsumme bis 9')
    page.click('#btnSend')
    page.wait_for_function("document.querySelectorAll('.msg.assistant .meta').length === 1", timeout=120000)
    page.click('.tool summary')
    page.screenshot(path=str(OUT / '8_code.png'), full_page=True)
    tool_summary = page.inner_text('.tool summary')
    tool_out = page.inner_text('.tool pre >> nth=1')
    page.fill('#input', 'Und jetzt mit Fehler')
    page.click('#btnSend')
    page.wait_for_function("document.querySelectorAll('.msg.assistant .meta').length === 2", timeout=60000)
    second_summary = page.inner_text('.tool >> nth=1 >> summary')
    page.screenshot(path=str(OUT / '9_code_error.png'), full_page=True)
    meta = page.inner_text('.msg.assistant .meta >> nth=0')
    b.close()
srv.terminate()

print('requests:', len(bodies))
b2 = bodies[1]
print('2nd roles:', [m['role'] for m in b2['messages']])
print('tool result sent:', repr(b2['messages'][-1]['content']))
print('assistant tool_calls:', b2['messages'][-2]['tool_calls'][0]['function']['name'], '| content', b2['messages'][-2]['content'])
print('tools declared:', [t.get('type') if t.get('type') != 'function' else t['function']['name'] for t in b2['tools']])
print('4th request tool result:', repr(bodies[3]['messages'][-1]['content'][:200]))
print('ui summary:', tool_summary, '| output:', repr(tool_out))
print('ui 2nd summary:', second_summary)
print('first meta:', meta.replace('\n', ' | '))
print('page errors:', errors)

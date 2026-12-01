"""Thinking, interactive artifacts, file attachments and read_url, with a fake OpenRouter and fake bridge.
Run from the repo root: python3 tests/ui_more_check.py"""
import json, subprocess, sys, time, pathlib, base64, io
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path('/tmp/ace-ui'); OUT.mkdir(exist_ok=True)
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8770', '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)
BRIDGE = 'https://script.google.com/macros/s/TEST/exec'
PAGE = '<html><head><title>Krakenwissen</title><script>var x=1</script></head><body><nav>Menü Start Impressum</nav><main><h1>Oktopusse</h1><p>Oktopusse haben drei Herzen.</p><ul><li>Blaues Blut</li><li>Acht Arme</li></ul></main><footer>© Fußzeile</footer></body></html>'

def bridge(route, req):
    d = json.loads(req.post_data)
    if d['action'] == 'ping': r = {'ok': True, 'root': 'Claude Memories'}
    elif d['action'] == 'fetch': r = {'status': 200, 'contentType': 'text/html; charset=utf-8', 'body': PAGE}
    else: r = {'error': 'Unbekannte Aktion: ' + d['action']}
    route.fulfill(status=200, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}, body=json.dumps(r))

def chunk(delta, finish=None):
    return 'data: ' + json.dumps({'choices': [{'delta': delta, **({'finish_reason': finish} if finish else {})}]}) + '\n\n'
ART = '''Hier ein kleines Spiel:

```html
<!DOCTYPE html><html><body style="font-family:sans-serif">
<h2>Klick-Zähler</h2><button id="b">Klick</button> <span id="n">0</span>
<p id="probe"></p>
<script>
let n=0; b.onclick=()=>{n++; document.getElementById('n').textContent=n};
let r='';
try { r = 'storage:' + localStorage.getItem('ace-chat-settings'); } catch(e) { r = 'blocked:' + e.name; }
try { r += ' parent:' + parent.document.title; } catch(e) { r += ' parentblocked'; }
document.getElementById('probe').textContent = r;
</script></body></html>
```

Viel Spaß!'''
replies = [
    chunk({'reasoning_details': [{'type': 'reasoning.text', 'index': 0, 'format': 'anthropic-claude-v1', 'text': 'Sie will ein Spiel. '}]}) +
    chunk({'reasoning_details': [{'type': 'reasoning.text', 'index': 0, 'text': 'Ich baue einen Zähler.', 'signature': 'sig'}]}) +
    chunk({'content': ART}, 'stop') + 'data: [DONE]\n\n',
    chunk({'content': 'Ich hab die Datei und das PDF.'}, 'stop') + 'data: [DONE]\n\n',
    chunk({'tool_calls': [{'index': 0, 'id': 'u1', 'type': 'function', 'function': {'name': 'read_url', 'arguments': json.dumps({'url': 'https://example.org/krake'})}}]}, 'tool_calls') + 'data: [DONE]\n\n',
    chunk({'content': 'Oktopusse haben drei Herzen!'}, 'stop') + 'data: [DONE]\n\n',
]
bodies = []
def api(route, req):
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})
    bodies.append(json.loads(req.post_data))
    route.fulfill(status=200, headers={'content-type': 'text/event-stream', 'access-control-allow-origin': '*'}, body=replies.pop(0))

# files to attach
import docx
d = docx.Document(); d.add_paragraph('Liebe Nisi, das ist ein Word-Brief.'); buf = io.BytesIO(); d.save(buf)
pdf = b'%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF'
files = [
    {'name': 'notiz.txt', 'mimeType': 'text/plain', 'buffer': 'Einkaufsliste: Zimt, Honig'.encode()},
    {'name': 'brief.docx', 'mimeType': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'buffer': buf.getvalue()},
    {'name': 'rechnung.pdf', 'mimeType': 'application/pdf', 'buffer': pdf},
]

errors = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800}, device_scale_factor=2, color_scheme='dark')
    ctx.route('https://openrouter.ai/**', api)
    ctx.route(BRIDGE + '*', bridge)
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto('http://localhost:8770/'); pg.wait_for_selector('#settings[open]')
    pg.fill('[name=apiKey]', 'sk-or-test'); pg.fill('[name=driveUrl]', BRIDGE); pg.fill('[name=driveToken]', 'TOKEN123')
    pg.click('#settings .actions .primary'); pg.wait_for_selector('#settings', state='hidden')
    pg.click('#btnThink')
    think_on = pg.get_attribute('#btnThink', 'aria-pressed')

    pg.fill('#input', 'Bau mir ein Spiel'); pg.click('#btnSend')
    pg.wait_for_selector('iframe.artifact-frame')
    frame = pg.frame_locator('iframe.artifact-frame')
    frame.locator('#b').click(); frame.locator('#b').click()
    clicks = frame.locator('#n').inner_text()
    probe = frame.locator('#probe').inner_text()
    time.sleep(0.6)
    height = pg.eval_on_selector('iframe.artifact-frame', 'f => f.style.height')
    thoughts = pg.inner_text('.thoughts summary')
    pg.click('.thoughts summary')
    pg.screenshot(path=str(OUT / '14_artifact.png'), full_page=True)

    pg.set_input_files('#fileInput', files)
    pg.wait_for_function("document.querySelectorAll('#thumbs .chip').length === 3")
    chips = pg.locator('#thumbs .chip').all_inner_texts()
    pg.fill('#input', 'Schau mal'); pg.click('#btnSend')
    pg.wait_for_function("document.querySelectorAll('.msg.assistant .meta').length === 2")
    pg.screenshot(path=str(OUT / '15_files.png'))

    pg.fill('#input', 'Lies https://example.org/krake'); pg.click('#btnSend')
    pg.wait_for_function("[...document.querySelectorAll('.tool summary')].some(s => s.textContent.includes('Webseite'))")
    pg.wait_for_function("[...document.querySelectorAll('.msg.assistant .body')].some(b => b.textContent.includes('drei Herzen'))")
    url_label = pg.locator('.tool summary').last.inner_text()
    print('bodies so far:', len(bodies), [m['role'] for m in bodies[-1]['messages']][-3:])
    b.close()
srv.terminate()

print('think button:', think_on, '| reasoning sent:', bodies[0].get('reasoning'), '| max_tokens:', bodies[0]['max_tokens'], '| temperature' in bodies[0])
print('thoughts summary:', thoughts)
print('artifact clicks:', clicks, '| probe:', probe, '| height:', height)
print('chips:', chips)
parts = bodies[1]['messages'][-1]['content']
print('file parts:', [(p['type'], (p.get('file') or {}).get('filename') or p.get('text', '')[:45]) for p in parts])
print('reasoning sent back on plain turn?', 'reasoning_details' in json.dumps(bodies[1]))
tool_msg = bodies[3]['messages'][-1]
print('read_url label:', url_label)
print('read_url result:', repr(tool_msg['content'][:160]))
print('menu/footer dropped:', 'Impressum' not in tool_msg['content'] and 'Fußzeile' not in tool_msg['content'])
print('page errors:', errors)

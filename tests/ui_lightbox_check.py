import json, subprocess, sys, time, base64, io
from PIL import Image
from playwright.sync_api import sync_playwright
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8771', '-d', str(__import__('pathlib').Path(__file__).resolve().parent.parent)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(0.8)
im = Image.new('RGB', (800, 500), (232, 128, 79)); buf = io.BytesIO(); im.save(buf, 'PNG')
sse = 'data: ' + json.dumps({'choices': [{'delta': {'content': 'Schönes Bild!'}, 'finish_reason': 'stop'}]}) + '\n\ndata: [DONE]\n\n'
def api(route, req):
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})
    route.fulfill(status=200, headers={'content-type': 'text/event-stream', 'access-control-allow-origin': '*'}, body=sse)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800}, device_scale_factor=2, color_scheme='dark', accept_downloads=True)
    ctx.route('https://openrouter.ai/**', api)
    pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('http://localhost:8771/'); pg.wait_for_selector('#settings[open]')
    pg.fill('[name=apiKey]', 'sk-or-test'); pg.click('#settings .actions .primary'); pg.wait_for_selector('#settings', state='hidden')
    pg.set_input_files('#fileInput', [{'name': 'foto.png', 'mimeType': 'image/png', 'buffer': buf.getvalue()}])
    pg.wait_for_selector('#thumbs img')
    pg.click('#btnSend'); pg.wait_for_selector('.msg.assistant .meta')
    pg.click('.imgs img'); pg.wait_for_selector('#lightbox[open]')
    pg.screenshot(path='/tmp/ace-ui/16_lightbox.png')
    with pg.expect_download() as dl: pg.click('#lbSave')
    print('download:', dl.value.suggested_filename, '| still open:', pg.is_visible('#lightbox'))
    pg.go_back(); time.sleep(0.3)
    print('closed by back:', not pg.evaluate("document.querySelector('#lightbox').open"))
    pg.click('.imgs img'); pg.wait_for_selector('#lightbox[open]'); pg.click('#lightboxImg'); time.sleep(0.3)
    print('closed by tap:', not pg.evaluate("document.querySelector('#lightbox').open"), '| errors:', errs)
    b.close()
srv.terminate()

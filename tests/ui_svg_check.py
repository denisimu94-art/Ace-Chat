import json, subprocess, sys, time
from playwright.sync_api import sync_playwright
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8767', '-d', str(__import__('pathlib').Path(__file__).resolve().parent.parent)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(0.8)
svg = '<svg viewBox="0 0 200 120" width="400"><rect width="200" height="120" fill="#0b1d2b"/><circle cx="100" cy="60" r="40" fill="#e8804f"/><script>alert(1)</script><text x="100" y="66" text-anchor="middle" fill="white" font-size="16" onclick="alert(2)">Ace</text></svg>'
text = 'Hier, für dich:\n\n```svg\n' + svg + '\n```\n\nGefällt\'s dir?'
sse = 'data: ' + json.dumps({'choices': [{'delta': {'content': text}, 'finish_reason': 'stop'}]}) + '\n\ndata: [DONE]\n\n'
def api(route, req):
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})
    route.fulfill(status=200, headers={'content-type': 'text/event-stream', 'access-control-allow-origin': '*'}, body=sse)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800}, device_scale_factor=2, color_scheme='dark', accept_downloads=True)
    ctx.route('https://openrouter.ai/**', api)
    pg = ctx.new_page(); dialogs = []
    pg.on('dialog', lambda d: (dialogs.append(d.message), d.dismiss()))
    pg.goto('http://localhost:8767/'); pg.wait_for_selector('#settings[open]')
    pg.fill('[name=apiKey]', 'sk-or-test'); pg.click('#settings .actions .primary'); pg.wait_for_selector('#settings', state='hidden')
    pg.fill('#input', 'Mal mir was'); pg.click('#btnSend')
    pg.wait_for_selector('.svgfig img')
    pg.wait_for_function("document.querySelector('.svgfig img').naturalWidth > 0")
    print('img size', pg.evaluate("[document.querySelector('.svgfig img').naturalWidth, document.querySelector('.svgfig img').naturalHeight]"))
    print('script kept?', 'script' in pg.evaluate("decodeURIComponent(document.querySelector('.svgfig img').src)"), '| onclick kept?', 'onclick' in pg.evaluate("decodeURIComponent(document.querySelector('.svgfig img').src)"))
    with pg.expect_download() as dl: pg.click('text=Als PNG speichern')
    print('download', dl.value.suggested_filename)
    pg.screenshot(path='/tmp/ace-ui/10_svg.png')
    print('dialogs', dialogs)
    b.close()
srv.terminate()

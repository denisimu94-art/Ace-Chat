"""Usage panel in the settings with a fake /api/v1/key. Run from the repo root."""
import json, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8772', '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(0.8)
KEY = {'data': {'label': 'Ace-Chat', 'limit': 20, 'limit_remaining': 14.57, 'limit_reset': None, 'usage': 5.43, 'usage_daily': 0.41, 'usage_weekly': 2.1, 'usage_monthly': 0.41}}
def api(route, req):
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})
    route.fulfill(status=200, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}, body=json.dumps(KEY))
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg = b.new_page(viewport={'width': 390, 'height': 800}, device_scale_factor=2, color_scheme='dark'); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.route('https://openrouter.ai/api/v1/key', api)
    pg.goto('http://localhost:8772/'); pg.wait_for_selector('#settings[open]')
    print('without key:', pg.inner_text('#usageInfo'))
    pg.fill('[name=apiKey]', 'sk-or-test'); pg.click('#settings .actions .primary'); pg.wait_for_selector('#settings', state='hidden')
    pg.click('#btnSettings'); pg.wait_for_function("document.querySelector('#usageInfo').textContent.includes('Limit')")
    print('with key:', pg.inner_text('#usageInfo').replace('\n', ' | '))
    pg.screenshot(path='/tmp/ace-ui/17_usage.png')
    print('errors:', errs)
    b.close()
srv.terminate()

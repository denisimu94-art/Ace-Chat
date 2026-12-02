"""Google is slow: the tasks page says so, shows the last list at once, gives up after 30 s with a retry,
and a slow save can't be sent twice. Run from the repo root: python3 tests/ui_slow_check.py"""
import json, subprocess, sys, time, pathlib, uuid
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8776', '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)
BRIDGE = 'https://script.google.com/macros/s/SLOW/exec'
SLOW = """
const real = window.fetch.bind(window);
window.__delay = 0; window.__hang = false;
window.fetch = async (url, opts = {}) => {
  if (String(url).startsWith('%s')) {
    const body = JSON.parse(opts.body || '{}');
    if (window.__hang && body.action === 'tasks') return new Promise((_, rej) => opts.signal && opts.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
    if (window.__delay) await new Promise((r) => setTimeout(r, window.__delay));
  }
  return real(url, opts);
};
""" % BRIDGE
state = {'tasks': [], 'saves': 0}
def bridge(route, req):
    d = json.loads(req.post_data); a = d['action']
    if a == 'tasks': r = {'tasks': state['tasks'], 'runs': [], 'setup': {'on': True, 'key': True}}
    elif a == 'task_save':
        state['saves'] += 1
        t = dict(d['task']); t.setdefault('id', str(uuid.uuid4()))
        for k in ('budgetCents', 'maxSteps', 'notes'): t[k] = int(t[k])
        state['tasks'] = [x for x in state['tasks'] if x['id'] != t['id']] + [t]; r = {'task': t}
    elif a in ('ping', 'prompt'): r = {'ok': True}
    else: r = {'error': 'Unbekannte Aktion: ' + a}
    route.fulfill(status=200, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}, body=json.dumps(r))
def api(route, req):
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})
    route.fulfill(status=200, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}, body='{"data":{}}')
errors, fails = [], []
def check(name, ok, detail=''):
    print(('OK   ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    if not ok: fails.append(name)
status = lambda pg: pg.inner_text('#tasksStatus')
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800}, timezone_id='Europe/Berlin')
    ctx.add_init_script(SLOW)
    ctx.route('https://openrouter.ai/**', api); ctx.route(BRIDGE + '*', bridge)
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto('http://localhost:8776/'); pg.wait_for_selector('#settings[open]')
    pg.fill('[name=apiKey]', 'sk-or-test'); pg.fill('[name=driveUrl]', BRIDGE); pg.fill('[name=driveToken]', 'T')
    pg.click('#settings .actions .primary'); pg.wait_for_selector('#settings', state='hidden'); pg.wait_for_timeout(500)

    pg.evaluate('window.__delay = 6000')
    pg.click('#btnChats'); pg.click('#btnTasks'); pg.wait_for_timeout(1000)
    check('first open says loading', 'Lade' in status(pg), status(pg))
    pg.wait_for_timeout(4000)
    check('then explains that Google is waking up', 'Google wacht gerade auf' in status(pg), status(pg))
    pg.wait_for_function("document.querySelector('#tasksStatus').textContent.includes('Eingeschaltet')", timeout=10000)

    pg.click('#btnTaskNew'); pg.wait_for_selector('#taskEdit[open]')
    pg.click('#btnTaskSave'); pg.click('#btnTaskSave', force=True); pg.wait_for_timeout(300)
    check('save button disabled while waiting', pg.locator('#btnTaskSave').is_disabled())
    pg.wait_for_timeout(4500)
    check('slow save explained', 'wacht gerade auf' in pg.inner_text('#taskEditStatus'), pg.inner_text('#taskEditStatus'))
    pg.wait_for_selector('#taskEdit', state='hidden', timeout=15000); pg.wait_for_timeout(7000)
    check('saved once despite two taps', state['saves'] == 1, state['saves'])
    pg.click('#tasks button[value=close]'); pg.wait_for_selector('#tasks', state='hidden')

    pg.reload(); pg.wait_for_timeout(1500)
    pg.evaluate('window.__hang = true')
    pg.click('#btnChats'); pg.click('#btnTasks'); pg.wait_for_timeout(500)
    check('list from last time shown at once', pg.locator('#taskList li').count() == 1 and 'Nachtschicht' in pg.inner_text('#taskList'), pg.inner_text('#taskList'))
    check('says it is updating', 'Wird aktualisiert' in status(pg), status(pg))
    pg.wait_for_function("document.querySelector('#tasksStatus').textContent.includes('antwortet gerade nicht')", timeout=40000)
    check('gives up with a retry button, list stays', pg.locator('#tasksStatus .retry').count() == 1 and pg.locator('#taskList li').count() == 1)
    pg.evaluate('window.__hang = false')
    pg.click('#tasksStatus .retry')
    pg.wait_for_function("document.querySelector('#tasksStatus').textContent.includes('Eingeschaltet')", timeout=10000)
    check('retry works', True)
    check('no page errors', not errors, errors)
    b.close()
srv.terminate()
sys.exit(1 if fails else 0)

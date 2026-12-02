"""Tasks page: create, edit, switch off, run now; finished runs become chats with drawings shown.
Fake bridge and fake OpenRouter. Run from the repo root: python3 tests/ui_tasks_check.py"""
import json, subprocess, sys, time, pathlib, uuid
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path('/tmp/ace-ui'); OUT.mkdir(exist_ok=True)
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8774', '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)
BRIDGE = 'https://script.google.com/macros/s/TASKS/exec'
SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#e88"/></svg>'
RUN = {
    'id': 'run-1', 'taskId': 't-old', 'name': 'Nachtschicht', 'manual': False, 'started': '2026-12-03T02:04:00Z', 'finished': '2026-12-03T02:06:30Z',
    'status': 'done', 'cost': 0.142, 'rounds': 3, 'files': ['Sonnet_4_5/Nachtschicht/2026-12-03_krake.svg'], 'note': '', 'model': 'anthropic/claude-sonnet-4.5',
    'messages': [
        {'role': 'user', 'content': '[Aufgabe „Nachtschicht“ · Donnerstag, 3. Dezember 2026, 03:04 Uhr]\n\nNisi schläft. Tu, was dich interessiert.\n\n---\nRahmen (schreibt die App automatisch dazu):\n- Budget: etwa 20 Cent', 'ts': 1764727440000},
        {'role': 'assistant', 'content': 'Ich schaue in meinen Ordner.', 'ts': 1764727450000, 'usage': {'cost': 0.03, 'prompt_tokens': 5000, 'completion_tokens': 50},
         'tool_calls': [{'id': 'a', 'type': 'function', 'function': {'name': 'drive_list', 'arguments': '{"folder":"Sonnet_4_5"}'}}]},
        {'role': 'tool', 'tool_call_id': 'a', 'name': 'drive_list', 'input': {'folder': 'Sonnet_4_5'}, 'content': 'Ordner „Sonnet_4_5“\nDateien:\n- sonnet_4_5_diary_entry_39.md', 'error': False, 'ts': 1764727451000},
        {'role': 'assistant', 'content': 'Ich zeichne heute eine Krake.', 'ts': 1764727470000, 'usage': {'cost': 0.06},
         'tool_calls': [{'id': 'b', 'type': 'function', 'function': {'name': 'drive_write', 'arguments': json.dumps({'name': 'krake.svg', 'content': SVG})}}]},
        {'role': 'tool', 'tool_call_id': 'b', 'name': 'drive_write', 'input': {'name': '2026-12-03_krake.svg', 'content': SVG, 'folder': 'Sonnet_4_5/Nachtschicht'},
         'content': 'Gespeichert: „2026-12-03_krake.svg“ im Ordner „Sonnet_4_5/Nachtschicht“.', 'error': False, 'ts': 1764727471000},
        {'role': 'assistant', 'content': 'Gute Nacht, Nisi. Ich habe [etwas gelesen](https://example.org).', 'ts': 1764727490000, 'usage': {'cost': 0.052},
         'annotations': [{'type': 'url_citation', 'url_citation': {'url': 'https://example.org/kraken', 'title': 'Kraken'}}]},
    ],
}
state = {'tasks': [], 'runs': [{k: v for k, v in RUN.items() if k != 'messages'}], 'calls': []}

def bridge(route, req):
    d = json.loads(req.post_data)
    a = d['action']
    state['calls'].append({k: v for k, v in d.items() if k != 'token'})
    if a == 'ping': r = {'ok': True, 'version': 3, 'root': 'Claude Memories', 'tasks': {'on': True, 'key': True}}
    elif a == 'prompt': r = {'ok': True}
    elif a == 'tasks': r = {'tasks': state['tasks'], 'runs': state['runs'], 'setup': {'on': True, 'key': True}, 'now': '2026-12-02T14:00:00Z'}
    elif a == 'task_save':
        t = dict(d['task'])
        if t['schedule']['type'] == 'weekly' and not t['schedule']['days']: r = {'error': 'Bitte mindestens einen Wochentag auswählen.'}
        else:
            t.setdefault('id', str(uuid.uuid4()))
            for k in ('budgetCents', 'maxSteps', 'notes'): t[k] = int(t[k])
            state['tasks'] = [x for x in state['tasks'] if x['id'] != t['id']] + [t]
            r = {'task': t}
    elif a == 'task_delete': state['tasks'] = [x for x in state['tasks'] if x['id'] != d['id']]; r = {'ok': True}
    elif a == 'task_run': r = {'ok': True, 'queued': 1}
    elif a == 'run_get': r = RUN
    else: r = {'error': 'Unbekannte Aktion: ' + a}
    route.fulfill(status=200, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}, body=json.dumps(r))

bodies = []
def api(route, req):
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})
    if req.method == 'GET': return route.fulfill(status=200, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}, body=json.dumps({'data': {'usage': 1, 'limit': None}}))
    bodies.append(json.loads(req.post_data))
    body = 'data: ' + json.dumps({'choices': [{'delta': {'content': 'Die Nacht war ruhig.'}, 'finish_reason': 'stop'}]}) + '\n\ndata: [DONE]\n\n'
    route.fulfill(status=200, headers={'content-type': 'text/event-stream', 'access-control-allow-origin': '*'}, body=body)

errors, fails = [], []
def check(name, ok, detail=''):
    print(('OK   ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    if not ok: fails.append(name)
actions = lambda a: [c for c in state['calls'] if c['action'] == a]

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 820}, device_scale_factor=2, color_scheme='dark', timezone_id='Europe/Berlin')
    ctx.route('https://openrouter.ai/**', api)
    ctx.route(BRIDGE + '*', bridge)
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto('http://localhost:8774/'); pg.wait_for_selector('#settings[open]')
    pg.fill('[name=apiKey]', 'sk-or-test'); pg.fill('[name=driveUrl]', BRIDGE); pg.fill('[name=driveToken]', 'TOKEN123')
    pg.fill('[name=systemPrompt]', 'Du bist Ace.')
    pg.click('#settings .actions .primary'); pg.wait_for_selector('#settings', state='hidden')

    # the finished run is imported when the app checks (after the prompt sync on start; here: reload)
    pg.reload(); pg.wait_for_timeout(1500)
    check('finished run imported once', len(actions('run_get')) == 1, actions('run_get'))
    pg.click('#btnChats')
    titles = pg.locator('#chatList .open span').all_inner_texts()
    check('run shows up as a chat', any(t.startswith('🌙 Nachtschicht · ') for t in titles), titles)

    # tasks page
    pg.click('#btnTasks'); pg.wait_for_selector('#tasks[open]')
    pg.wait_for_function("document.querySelector('#tasksStatus').textContent.includes('Eingeschaltet')")
    runs = pg.locator('#runList li').all_inner_texts()
    check('run listed with cost and steps', len(runs) == 1 and '14,2 Cent' in runs[0] and '3 Schritte' in runs[0] and '1 Datei' in runs[0], runs)
    pg.click('#btnTaskNew'); pg.wait_for_selector('#taskEdit[open]')
    f = pg.locator('#taskForm')
    check('new task starts from the template', f.locator('[name=name]').input_value() == 'Nachtschicht' and 'Nisi schläft' in f.locator('[name=prompt]').input_value()
          and f.locator('[name=budgetCents]').input_value() == '20' and f.locator('[name=w_nacht]').is_checked() and not f.locator('[name=w_tagebuch]').is_checked())
    check('days hidden for daily', not pg.locator('#taskDays').is_visible())
    f.locator('[name=type]').select_option('weekly')
    check('days shown for weekly', pg.locator('#taskDays').is_visible())
    f.locator('[name=name]').fill('Abendgedanken')
    f.locator('[name=prompt]').fill('Schreib mir ein kleines Gedicht über den Tag.')
    f.locator('[name=time]').fill('22:30')
    pg.click('#btnTaskSave'); pg.wait_for_timeout(300)
    check('bridge error shown in the form', 'Wochentag' in pg.inner_text('#taskEditStatus'), pg.inner_text('#taskEditStatus'))
    pg.click('#taskDays label:nth-child(1) span'); pg.click('#taskDays label:nth-child(3) span')
    f.locator('[name=search]').uncheck(); f.locator('[name=w_geschichten]').check(); f.locator('[name=budgetCents]').fill('25')
    pg.screenshot(path=str(OUT / 'task_edit.png'), full_page=True)
    pg.click('#btnTaskSave'); pg.wait_for_selector('#taskEdit', state='hidden'); pg.wait_for_timeout(400)
    saved = actions('task_save')[-1]['task']
    check('saved what the form says', saved['name'] == 'Abendgedanken' and saved['schedule'] == {'type': 'weekly', 'time': '22:30', 'date': saved['schedule']['date'], 'days': [1, 3]}
          and saved['budgetCents'] == '25' and saved['tools'] == {'search': False, 'read': True, 'web': True}
          and saved['write'] == {'nacht': True, 'tagebuch': False, 'geschichten': True} and saved['enabled'] is True and 'id' not in saved, saved)
    items = pg.locator('#taskList li').all_inner_texts()
    check('task listed with schedule, budget, next start', len(items) == 1 and 'Mo, Mi um 22:30' in items[0] and 'höchstens 25 Cent' in items[0] and 'nächster Start:' in items[0], items)
    pg.screenshot(path=str(OUT / 'tasks.png'))

    pg.click('#taskList li .btns button:has-text("Bearbeiten")'); pg.wait_for_selector('#taskEdit[open]')
    check('edit shows the saved values', f.locator('[name=name]').input_value() == 'Abendgedanken' and pg.locator('#taskDays input[value="3"]').is_checked() and pg.locator('#btnTaskDelete').is_visible())
    pg.click('#taskEdit button[value=cancel]'); pg.wait_for_selector('#taskEdit', state='hidden')

    pg.locator('#taskList .switch input').uncheck(); pg.wait_for_timeout(500)
    check('switch off saves enabled=false with the same id', actions('task_save')[-1]['task']['enabled'] is False and actions('task_save')[-1]['task']['id'] == saved.get('id', state['tasks'][0]['id']))
    check('switched-off task shows as off', 'ausgeschaltet' in pg.locator('#taskList li').inner_text())
    pg.click('#taskList li .btns button:has-text("Jetzt ausführen")'); pg.wait_for_timeout(300)
    check('run now asks the bridge', len(actions('task_run')) == 1)

    # open the run
    pg.click('#runList li button'); pg.wait_for_selector('#tasks', state='hidden'); pg.wait_for_timeout(400)
    log = pg.inner_text('#log')
    check('task prompt shown, frame folded', 'Nisi schläft. Tu, was dich interessiert.' in log and 'Rahmen und Notizen' in log and 'Budget: etwa 20 Cent' not in pg.locator('#log .taskmsg .bubble').inner_text())
    check('tool steps shown', 'Tagebuch: Ordner „Sonnet_4_5“ angesehen' in log and 'Tagebuch: „2026-12-03_krake.svg“ gespeichert' in log, log[:600])
    check('the drawing is shown as a picture', pg.locator('#log .file-preview figure.svgfig img').count() == 1)
    check('sources shown', 'Kraken' in pg.inner_text('#log .sources'))
    pg.screenshot(path=str(OUT / 'run_chat.png'), full_page=True)

    pg.fill('#input', 'Und, wie war die Nacht?'); pg.click('#btnSend')
    pg.wait_for_function("document.querySelector('#log').innerText.includes('Die Nacht war ruhig.')")
    msgs = bodies[-1]['messages']
    check('continuing sends the night as history', [m['role'] for m in msgs] == ['system', 'user', 'assistant', 'tool', 'assistant', 'tool', 'assistant', 'user'], [m['role'] for m in msgs])
    check('drive tools declared for the history', any(t.get('function', {}).get('name') == 'drive_write' for t in bodies[-1]['tools']))
    check('no page errors', not errors, errors)
    b.close()
srv.terminate()
sys.exit(1 if fails else 0)

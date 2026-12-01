"""A reply that breaks off because the app went to the background: Ace writes on when it's back.
Fake OpenRouter inside the page (a stream that can be cut), fake page visibility.
Run from the repo root: python3 tests/ui_resume_check.py"""
import json, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8771', '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)

FAKE = r"""
window.__bodies = [];
window.__plan = [];
const realFetch = window.fetch.bind(window);
window.fetch = async (url, opts) => {
  if (!String(url).includes('openrouter.ai/api/v1/chat/completions')) return realFetch(url, opts);
  window.__bodies.push(JSON.parse(opts.body));
  const step = window.__plan.shift();
  const enc = new TextEncoder();
  const stream = new ReadableStream({ start(c) {
    for (const ch of step.chunks) c.enqueue(enc.encode(ch));
    if (step.hang) window.__break = () => c.error(new TypeError('network error')); else c.close();
  } });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
};
let hidden = false;
Object.defineProperty(document, 'hidden', { get: () => hidden, configurable: true });
Object.defineProperty(document, 'visibilityState', { get: () => (hidden ? 'hidden' : 'visible'), configurable: true });
window.__setHidden = (h) => { hidden = h; document.dispatchEvent(new Event('visibilitychange')); };
"""

def chunk(delta, finish=None):
    return 'data: ' + json.dumps({'choices': [{'delta': delta, **({'finish_reason': finish} if finish else {})}]}) + '\n\n'
USAGE = 'data: ' + json.dumps({'choices': [], 'usage': {'prompt_tokens': 900, 'completion_tokens': 20, 'cost': 0.001, 'prompt_tokens_details': {'cached_tokens': 800}}}) + '\n\n'
DONE = 'data: [DONE]\n\n'
THINK = chunk({'reasoning_details': [{'type': 'reasoning.text', 'index': 0, 'format': 'anthropic-claude-v1', 'text': 'Hm. '}]})

errors, fails = [], []
def check(name, ok, detail=''):
    print(('OK   ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    if not ok: fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800})
    ctx.add_init_script(FAKE)
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto('http://localhost:8771/'); pg.wait_for_selector('#settings[open]')
    pg.fill('[name=apiKey]', 'sk-or-test')
    pg.click('#settings .actions .primary'); pg.wait_for_selector('#settings', state='hidden')
    last = lambda: pg.locator('.msg.assistant').last
    n_bodies = lambda: pg.evaluate('window.__bodies.length')

    # A: plain text, app goes to the background, connection breaks, Ace writes on when it's back
    pg.evaluate('(p) => window.__plan.push(...p)', [
        {'chunks': [chunk({'content': 'Hallo Nisi, ich erzähl dir '})], 'hang': True},
        {'chunks': [chunk({'content': ' von den Kraken.'}, 'stop'), USAGE, DONE]},
    ])
    pg.fill('#input', 'Erzähl was'); pg.click('#btnSend')
    pg.wait_for_function("document.querySelector('#log').innerText.includes('ich erzähl dir')")
    pg.evaluate('window.__setHidden(true)'); pg.evaluate('window.__break()')
    pg.wait_for_timeout(400)
    check('A: nothing is resent while the app is in the background', n_bodies() == 1, n_bodies())
    pg.evaluate('window.__setHidden(false)')
    pg.wait_for_function("document.querySelector('#log').innerText.includes('von den Kraken.')")
    pg.wait_for_timeout(300)
    body2 = pg.evaluate('window.__bodies[1]')
    lastmsg = body2['messages'][-1]
    check('A: continuation request ends with the unfinished text, trimmed', lastmsg['role'] == 'assistant' and lastmsg['content'][0]['text'] == 'Hallo Nisi, ich erzähl dir', lastmsg)
    check('A: one answer bubble with the whole text', pg.locator('.msg.assistant').count() == 1 and last().locator(':scope > .body').first.inner_text().strip() == 'Hallo Nisi, ich erzähl dir von den Kraken.', last().inner_text())
    check('A: no error left, meta says it was continued', last().locator('.err').count() == 0 and 'nach Abbruch weitergeschrieben' in last().inner_text(), last().inner_text())
    stored = pg.evaluate("""async () => { const r = indexedDB.open('ace-chat'); await new Promise(x => r.onsuccess = x);
      const db = r.result; const names = [...db.objectStoreNames]; const tx = db.transaction(names[0]);
      const all = await new Promise(x => { const q = tx.objectStore(names[0]).getAll(); q.onsuccess = () => x(q.result); });
      return all.flatMap(c => c.messages).filter(m => m.role === 'assistant').map(m => [m.content, !!m.error, !!m.dropped]); }""")
    check('A: saved answer is complete and clean', stored == [['Hallo Nisi, ich erzähl dir von den Kraken.', False, False]], stored)

    # B: thinking on: the broken answer starts over (Claude can't continue while thinking)
    pg.click('#btnThink')
    pg.evaluate('(p) => window.__plan.push(...p)', [
        {'chunks': [THINK, chunk({'content': 'Erster Versuch'})], 'hang': True},
        {'chunks': [THINK, chunk({'content': 'Zweiter Versuch, komplett.'}, 'stop'), USAGE, DONE]},
    ])
    pg.fill('#input', 'Und jetzt mit Denken'); pg.click('#btnSend')
    pg.wait_for_function("document.querySelector('#log').innerText.includes('Erster Versuch')")
    pg.evaluate('window.__setHidden(true)'); pg.evaluate('window.__break()'); pg.wait_for_timeout(300)
    pg.evaluate('window.__setHidden(false)')
    pg.wait_for_function("document.querySelector('#log').innerText.includes('Zweiter Versuch')")
    pg.wait_for_timeout(300)
    body4 = pg.evaluate('window.__bodies[3]')
    check('B: restart request ends with the user message', body4['messages'][-1]['role'] == 'user', body4['messages'][-1]['role'])
    log = pg.inner_text('#log')
    check('B: the broken first try is gone', 'Erster Versuch' not in log and pg.locator('.msg.assistant').count() == 2, log[-300:])
    pg.click('#btnThink')

    # C: connection drops while Ace is on screen: no automatic retry, but a button to let him write on
    pg.evaluate('(p) => window.__plan.push(...p)', [
        {'chunks': [chunk({'content': 'Mitten im Satz'})], 'hang': True},
    ])
    pg.fill('#input', 'Noch was'); pg.click('#btnSend')
    pg.wait_for_function("document.querySelector('#log').innerText.includes('Mitten im Satz')")
    pg.evaluate('window.__break()'); pg.wait_for_timeout(400)
    check('C: no automatic retry while visible', n_bodies() == 5, n_bodies())
    btn = last().get_by_role('button', name='Weiterschreiben lassen')
    check('C: error and continue button shown', btn.count() == 1 and 'mitten in der Antwort' in last().inner_text(), last().inner_text())
    pg.evaluate('(p) => window.__plan.push(...p)', [{'chunks': [chunk({'content': ' und fertig.'}, 'stop'), USAGE, DONE]}])
    btn.click()
    pg.wait_for_function("document.querySelector('#log').innerText.includes('und fertig.')")
    pg.wait_for_timeout(300)
    check('C: continued by tap', last().locator(':scope > .body').first.inner_text().strip() == 'Mitten im Satz und fertig.', last().inner_text())

    # D: dead network after coming back: gives up after 3 automatic tries
    plan = [{'chunks': [chunk({'content': 'Fast'})], 'hang': True}]
    pg.evaluate('(p) => window.__plan.push(...p)', plan)
    pg.fill('#input', 'Letzte'); pg.click('#btnSend')
    pg.wait_for_function("document.querySelector('#log').innerText.includes('Fast')")
    for i in range(4):
        pg.evaluate('(p) => window.__plan.push(...p)', [{'chunks': [], 'hang': True}])
        pg.evaluate('window.__setHidden(true)'); pg.evaluate('window.__break()'); pg.wait_for_timeout(200)
        pg.evaluate('window.__setHidden(false)'); pg.wait_for_timeout(300)
    check('D: at most 3 automatic tries', n_bodies() == 6 + 1 + 3, n_bodies())
    check('D: text so far is kept', 'Fast' in last().inner_text(), last().inner_text())

    check('no page errors', not errors, errors)
    b.close()
srv.terminate()
sys.exit(1 if fails else 0)

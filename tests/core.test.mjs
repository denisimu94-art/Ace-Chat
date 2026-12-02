// Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pythonCalls, toolResultText, joinPart, buildBody, SSEParser, applyChunk, newReplyState, activeMessages, DEFAULT_SETTINGS, cacheRemaining, usageSummary, isNetworkDrop, canContinue, runToChat } from '../core.js';

const S = { ...DEFAULT_SETTINGS, systemPrompt: 'Du bist Ace.', timestamps: false };
const chat = (messages, extra = {}) => ({ id: 'c1', messages, cutoff: 0, summary: '', ...extra });
const u = (content, more = {}) => ({ role: 'user', content, ts: 0, ...more });
const a = (content, more = {}) => ({ role: 'assistant', content, ts: 0, ...more });
const marks = (body) => body.messages.flatMap((m, i) => m.content.flatMap((p, j) => (p.cache_control ? [[i, j, p.cache_control]] : [])));

test('1h breakpoints on system and the last two user messages', () => {
  const b = buildBody(chat([u('a'), a('b'), u('c'), a('d'), u('e')]), S);
  assert.equal(b.messages[0].role, 'system');
  const m = marks(b);
  assert.deepEqual(m.map(([i]) => i), [0, 3, 5]);
  for (const [, , cc] of m) assert.deepEqual(cc, { type: 'ephemeral', ttl: '1h' });
  assert.equal(b.session_id, 'c1');
  assert.equal(b.stream, true);
});

test('5 minute TTL omits the ttl field, off sends no breakpoints', () => {
  assert.deepEqual(marks(buildBody(chat([u('x')]), { ...S, cacheTTL: '5m' }))[0][2], { type: 'ephemeral' });
  assert.equal(marks(buildBody(chat([u('x')]), { ...S, cacheTTL: 'off' })).length, 0);
});

test('never more than 4 breakpoints', () => {
  const msgs = []; for (let i = 0; i < 20; i++) msgs.push(u('q' + i), a('r' + i));
  msgs.push(u('last'));
  assert.ok(marks(buildBody(chat(msgs), S)).length <= 4);
});

test('pending, failed, empty and handover messages are not sent', () => {
  const c = chat([u('a'), a('', { error: 'x' }), u('b'), a('teil', { stopped: true }), u('c'), a('', { pending: true })]);
  const act = activeMessages(c).map((m) => m.content);
  assert.deepEqual(act, ['a', 'b', 'teil', 'c']);
  const c2 = chat([u('a'), a('alt'), a('Übergabe', { kind: 'summary' }), u('neu')], { cutoff: 3, summary: 'Übergabe' });
  const b = buildBody(c2, S);
  assert.deepEqual(b.messages.map((m) => m.role), ['system', 'user']);
  assert.match(b.messages[0].content[0].text, /Du bist Ace\.[\s\S]*Übergabe/);
});

test('images come before the text, and the text carries the breakpoint', () => {
  const b = buildBody(chat([u('schau mal', { images: ['data:image/jpeg;base64,AAA'] })]), S);
  const parts = b.messages[1].content;
  assert.equal(parts[0].type, 'image_url');
  assert.equal(parts[1].type, 'text');
  assert.ok(parts[1].cache_control && !parts[0].cache_control);
});

test('timestamps prefix the user text', () => {
  const b = buildBody(chat([u('hi', { ts: new Date(2026, 11, 1, 15, 7).getTime() })]), { ...S, timestamps: true });
  assert.equal(b.messages[1].content[0].text, '[Di, 1.12.2026, 15:07]\nhi');
});

test('extra user text (handover request) is appended and cached', () => {
  const b = buildBody(chat([u('a'), a('b')]), S, 'Bitte Übergabe');
  const last = b.messages.at(-1);
  assert.equal(last.role, 'user');
  assert.equal(last.content[0].text, 'Bitte Übergabe');
  assert.ok(last.content[0].cache_control);
});

test('web search tool and temperature', () => {
  const b = buildBody(chat([u('a')]), { ...S, temperature: '0,7', webSearchMaxUses: 2 });
  assert.equal(b.temperature, 0.7);
  assert.deepEqual(b.tools[0], { type: 'openrouter:web_search', parameters: { max_results: 5, max_uses: 2 } });
  assert.equal(b.tools[1].function.name, 'run_python');
  assert.equal(buildBody(chat([u('a')]), { ...S, webSearch: false, codeExec: false }).tools, undefined);
  assert.equal(buildBody(chat([u('a')]), S).temperature, undefined);
});

test('SSE parser copes with split chunks, comments and DONE', () => {
  const p = new SSEParser();
  let out = p.feed(': OPENROUTER PROCESSING\n\ndata: {"choices":[{"delta":{"content":"Hal');
  assert.equal(out.length, 0);
  out = p.feed('lo"}}]}\n\ndata: [DONE]\n\n');
  assert.equal(out.length, 2);
  assert.equal(out[0].json.choices[0].delta.content, 'Hallo');
  assert.ok(out[1].done);
});

test('applyChunk gathers text, sources, usage, provider and errors', () => {
  const st = newReplyState();
  applyChunk(st, { id: 'gen-1', provider: 'Amazon Bedrock', choices: [{ delta: { content: 'Hi' } }] });
  applyChunk(st, { choices: [{ delta: { content: ' du', annotations: [{ type: 'url_citation', url_citation: { url: 'https://x.de', title: 'X' } }] } }] });
  applyChunk(st, { choices: [{ delta: {}, finish_reason: 'stop' }] });
  applyChunk(st, { choices: [], usage: { prompt_tokens: 12000, completion_tokens: 50, cost: 0.004, prompt_tokens_details: { cached_tokens: 11800, cache_write_tokens: 0 } } });
  assert.equal(st.content, 'Hi du');
  assert.equal(st.provider, 'Amazon Bedrock');
  assert.deepEqual(st.sources, [{ url: 'https://x.de', title: 'X' }]);
  assert.equal(st.finish, 'stop');
  assert.deepEqual(usageSummary(st.usage), { prompt: 12000, completion: 50, cacheRead: 11800, cacheWrite: 0, cost: 0.004 });
  applyChunk(st, { error: { message: 'kaputt' } });
  assert.equal(st.error, 'kaputt');
});

test('cache countdown', () => {
  const c = { lastRequestAt: 1000 };
  assert.equal(cacheRemaining(c, { cacheTTL: '1h' }, 1000 + 10 * 60000), 50 * 60000);
  assert.equal(cacheRemaining(c, { cacheTTL: '5m' }, 1000 + 10 * 60000), 0);
  assert.equal(cacheRemaining(c, { cacheTTL: 'off' }, 1000), 0);
});

test('text around a web search gets a paragraph break', () => {
  assert.equal(joinPart('ob sie funktioniert:', 'Ha! Funktioniert.', false), '\n\nHa! Funktioniert.');
  assert.equal(joinPart('Ich schaue nach.', 'Gefunden', false), '\n\nGefunden');
  assert.equal(joinPart('Ich schaue nach', 'gefunden', true), '\n\ngefunden');
  assert.equal(joinPart('Hal', 'lo', false), 'lo');
  assert.equal(joinPart('Das ist ', 'Gut', false), 'Gut');
  assert.equal(joinPart('um 16', ':24', false), ':24');
  assert.equal(joinPart('U.S', '.A.', false), '.A.');
  assert.equal(joinPart('', 'Hi', false), 'Hi');
});

test('tool calls stream in pieces and are parsed', () => {
  const st = newReplyState();
  applyChunk(st, { choices: [{ delta: { content: 'Ich rechne kurz.' } }] });
  applyChunk(st, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'toolu_1', type: 'function', function: { name: 'run_python', arguments: '' } }] } }] });
  applyChunk(st, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"code": "print(' } }] } }] });
  applyChunk(st, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '2**10)"}' } }] }, finish_reason: 'tool_calls' }] });
  const calls = pythonCalls(st);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, 'toolu_1');
  assert.equal(calls[0].code, 'print(2**10)');
  assert.equal(st.finish, 'tool_calls');
});

test('history with a code run becomes assistant tool_calls plus a tool result', () => {
  const c = chat([
    u('rechne'),
    a('', { toolCalls: [{ id: 't1', name: 'run_python', args: '{"code":"print(1)"}' }] }),
    { role: 'tool', toolCallId: 't1', code: 'print(1)', output: '1\n', images: ['x'] },
    a('Ergebnis: 1'),
    u('danke'),
  ]);
  const b = buildBody(c, { ...S, codeExec: false });
  const roles = b.messages.map((m) => m.role);
  assert.deepEqual(roles, ['system', 'user', 'assistant', 'tool', 'assistant', 'user']);
  assert.equal(b.messages[2].content, null);
  assert.equal(b.messages[2].tool_calls[0].function.name, 'run_python');
  assert.equal(b.messages[3].tool_call_id, 't1');
  assert.match(b.messages[3].content, /^1\n\[1 Diagramm wurde Nisi angezeigt\]$/);
  assert.ok(b.tools.some((t) => t.function && t.function.name === 'run_python'), 'tool stays declared');
});

test('a tool call without a stored result still gets one', () => {
  const c = chat([u('x'), a('Moment', { toolCalls: [{ id: 't9', name: 'run_python', args: '{}' }] })]);
  const b = buildBody(c, S);
  assert.equal(b.messages.at(-1).role, 'tool');
  assert.match(b.messages.at(-1).content, /Abgebrochen/);
  assert.deepEqual(b.messages.at(-2).content, [{ type: 'text', text: 'Moment' }]);
});

test('tool result text covers errors and empty output', () => {
  assert.equal(toolResultText({ output: '', result: '' }), '(keine Ausgabe)');
  assert.match(toolResultText({ output: 'a\n', error: 'NameError: x' }), /a\nFehler:\nNameError: x/);
  assert.equal(toolResultText({ result: '42' }), '42');
});

test('drive tools are offered only when the bridge is set up, and parsed', async () => {
  const { clientCalls } = await import('../core.js');
  const off = buildBody(chat([u('a')]), { ...S, webSearch: false, codeExec: false });
  assert.equal(off.tools, undefined);
  const on = buildBody(chat([u('a')]), { ...S, webSearch: false, codeExec: false, driveUrl: 'https://x/exec', driveToken: 't' });
  assert.deepEqual(on.tools.map((t) => t.function.name), ['drive_list', 'drive_read', 'drive_write', 'read_url']);
  const st = newReplyState();
  applyChunk(st, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'drive_read', arguments: '{"name":"sonnet_core.md"}' } }, { index: 1, id: 'b', function: { name: 'drive_write', arguments: '{"name":"x.md"}' } }] } }] });
  const calls = clientCalls(st);
  assert.equal(calls[0].input.name, 'sonnet_core.md');
  assert.equal(calls[0].badArgs, false);
  assert.equal(calls[1].badArgs, true, 'write without content is refused');
});

test('thinking adds a reasoning budget, raises max_tokens and drops temperature', () => {
  const b = buildBody(chat([u('a')]), { ...S, thinking: true, thinkingBudget: 6000, maxTokens: 8192, temperature: '0,5' });
  assert.deepEqual(b.reasoning, { max_tokens: 6000 });
  assert.equal(b.max_tokens, 10096);
  assert.equal(b.temperature, undefined);
  assert.equal(buildBody(chat([u('a')]), S).reasoning, undefined);
});

test('reasoning streams in, merges by index and goes back with tool calls', () => {
  const st = newReplyState();
  applyChunk(st, { choices: [{ delta: { reasoning: 'Hmm', reasoning_details: [{ type: 'reasoning.text', index: 0, format: 'anthropic-claude-v1', text: 'Hmm, ' }] } }] });
  applyChunk(st, { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'ich rechne.' }] } }] });
  applyChunk(st, { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.text', index: 0, signature: 'sig123' }] } }] });
  assert.equal(st.reasoning, 'Hmm, ich rechne.');
  assert.deepEqual(st.rdetails[0], { type: 'reasoning.text', format: 'anthropic-claude-v1', index: 0, text: 'Hmm, ich rechne.', signature: 'sig123' });
  const c = chat([u('x'), a('', { toolCalls: [{ id: 't1', name: 'run_python', args: '{"code":"1"}' }], reasoningDetails: st.rdetails }),
    { role: 'tool', toolCallId: 't1', output: '1' }]);
  const b = buildBody(c, { ...S, thinking: true });
  assert.equal(b.messages[2].reasoning_details[0].signature, 'sig123');
});

test('attached files become file and text parts before the message text', () => {
  const m = u('lies das', { files: [
    { kind: 'pdf', name: 'brief.pdf', dataUrl: 'data:application/pdf;base64,JVBE' },
    { kind: 'text', name: 'notiz.txt', text: 'Hallo' },
  ] });
  const parts = buildBody(chat([m]), S).messages[1].content;
  assert.deepEqual(parts.map((p) => p.type), ['file', 'text', 'text']);
  assert.equal(parts[0].file.filename, 'brief.pdf');
  assert.equal(parts[1].text, 'Datei „notiz.txt“:\n\nHallo');
  assert.ok(parts[2].cache_control, 'breakpoint stays on the message text');
});

test('a broken-off reply is continued with its own text as the last message, cache marks stay on user turns', () => {
  const c = chat([u('erzähl'), a('Es war einmal', { pending: true })]);
  const b = buildBody(c, S, '', { prefill: 'Es war einmal' });
  const last = b.messages[b.messages.length - 1];
  assert.equal(last.role, 'assistant');
  assert.equal(last.content[0].text, 'Es war einmal');
  assert.ok(!last.content[0].cache_control);
  assert.equal(b.messages.filter((m) => m.role === 'assistant').length, 1, 'the pending reply itself is not sent twice');
  assert.ok(b.messages[1].content.at(-1).cache_control);
});

test('only plain text replies are continued; thinking, searches and half tool calls start over', () => {
  const m = a('Es war einmal', { dropped: true });
  assert.equal(canContinue(m, S), true);
  assert.equal(canContinue(m, { ...S, thinking: true }), false);
  assert.equal(canContinue({ ...m, reasoning: 'hm' }, S), false);
  assert.equal(canContinue({ ...m, sources: [{ url: 'x' }] }, S), false);
  assert.equal(canContinue({ ...m, partialCalls: true }, S), false);
  assert.equal(canContinue({ ...m, content: '  ' }, S), false);
});

test('network drops are told apart from errors', () => {
  assert.equal(isNetworkDrop(new TypeError('network error')), true);
  assert.equal(isNetworkDrop(new TypeError('Failed to fetch')), true);
  assert.equal(isNetworkDrop(new TypeError('Load failed')), true);
  assert.equal(isNetworkDrop(new TypeError("Cannot read properties of undefined (reading 'x')")), false);
  assert.equal(isNetworkDrop(new Error('network error')), false);
});

test('a task run becomes a chat that can be continued: tool calls paired, tools declared, prompt marked', () => {
  const run = {
    id: 'r1', name: 'Nachtschicht', started: '2026-12-03T02:04:00Z', finished: '2026-12-03T02:06:00Z', status: 'done', cost: 0.12, model: 'anthropic/claude-sonnet-4.5',
    messages: [
      { role: 'user', content: '[Aufgabe „Nachtschicht“ · …]\n\nNisi schläft.\n\n---\nRahmen …', ts: 1 },
      { role: 'assistant', content: 'Ich schaue.', ts: 2, usage: { cost: 0.03 }, tool_calls: [
        { id: 'a', type: 'function', function: { name: 'drive_list', arguments: '{"folder":"Sonnet_4_5"}' } },
        { id: 'b', type: 'function', function: { name: 'drive_write', arguments: '{"name":"x.md","content":"Hi","folder":"Sonnet_4_5"}' } },
      ] },
      { role: 'tool', tool_call_id: 'a', name: 'drive_list', input: { folder: 'Sonnet_4_5' }, content: 'Ordner „Sonnet_4_5“\nDateien:', ts: 3 },
      { role: 'tool', tool_call_id: 'b', name: 'drive_write', input: { name: 'x.md', content: 'Hi', folder: 'Sonnet_4_5' }, content: 'In „Sonnet_4_5“ darf diese Aufgabe nichts speichern.', error: true, hint: '[Hinweis vom Skript: letzter Schritt]', ts: 4 },
      { role: 'assistant', content: 'Gute Nacht.', ts: 5, annotations: [{ type: 'url_citation', url_citation: { url: 'https://x.org', title: 'X' } }] },
    ],
  };
  const c = runToChat(run, () => chat([]));
  assert.match(c.title, /^🌙 Nachtschicht · /);
  assert.equal(c.nightRun, 'r1');
  assert.equal(c.messages[0].task, true);
  assert.equal(c.messages[2].label, 'Tagebuch: Ordner „Sonnet_4_5“ angesehen');
  assert.match(c.messages[3].error, /darf diese Aufgabe nichts speichern[\s\S]*letzter Schritt/);
  assert.equal(c.messages[4].sources[0].url, 'https://x.org');
  c.messages.push(u('Und, wie war die Nacht?'));
  const b = buildBody(c, { ...S, driveUrl: 'https://script.google.com/x/exec', driveToken: 't' });
  assert.deepEqual(b.messages.map((m) => m.role), ['system', 'user', 'assistant', 'tool', 'tool', 'assistant', 'user']);
  assert.deepEqual(b.messages[2].tool_calls.map((t) => t.function.name), ['drive_list', 'drive_write']);
  assert.match(b.messages[4].content, /^Fehler:\nIn „Sonnet_4_5“/);
  assert.ok(b.tools.some((t) => t.function && t.function.name === 'drive_write'));

  const failed = runToChat({ ...run, status: 'error', note: 'Monatslimit erreicht', messages: run.messages.slice(0, 1) }, () => chat([]));
  assert.match(failed.messages.at(-1).error, /abgebrochen: Monatslimit erreicht/);
  assert.equal(activeMessages(failed).length, 1, 'the error line is not sent to Ace');
});

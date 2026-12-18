// Runs inside the web container's network namespace. Every request crosses Nginx.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { events } from '../contracts/check.mjs';

const base = 'http://localhost:8080';
const prompt = 'MP-HTTP-PROBE-a31d7';
const outcomes = { completed: [], canceled: [] };
const payload = { model: 'demo', messages: [{ role: 'user', content: prompt }] };

async function guest() {
  const jar = new Map();
  let csrf;
  async function request(path, { body, id, headers, method = 'POST', signal } = {}) {
    const response = await fetch(base + '/api/' + path, {
      method, signal: signal ?? AbortSignal.timeout(12000), redirect: 'error',
      headers: {
        Origin: base,
        Cookie: Array.from(jar, pair => pair.join('=')).join('; '),
        ...(csrf && { 'X-CSRF-Token': csrf }),
        ...(id && { 'Idempotency-Key': id }),
        ...(body && { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const name = pair.split('=')[0];
      assert.ok(/;\s*HttpOnly/i.test(cookie) && /;\s*SameSite=Strict/i.test(cookie));
      assert.ok(/;\s*Path=\/(;|$)/i.test(cookie) && !/;\s*(Domain|Secure)/i.test(cookie));
      jar.set(name, pair.slice(name.length + 1));
    }
    return response;
  }
  const bootstrap = () => request('bootstrap', {method: 'GET'}).then(r => r.json());
  const initial = await bootstrap();
  assert.equal(initial.model, 'demo');
  assert.equal(initial.available, true);
  const { catalog } = initial;
  assert.deepEqual([...new Set(catalog.map(m => m.provider))].sort(), ['anthropic', 'google', 'openai']);
  assert.equal(new Set(catalog.map(m => m.id)).size, catalog.length);
  for (const { id, provider, name, reasoning } of catalog) {
    assert.ok(id.startsWith(provider + '/') && name && Array.isArray(reasoning));
  }
  assert.equal(initial.sessionActive, false);
  assert.equal(initial.googleEnabled, false);
  assert.equal(initial.authEnabled, false);
  assert.ok(!('accessEmail' in initial));
  assert.ok(initial.csrfToken && jar.has('MP_CSRF'));
  csrf = initial.csrfToken;
  await problem(await request('chat/stream', {id: randomUUID(), body: payload}), 401);
  const create = () => request('sessions/guest').then(r => r.json());
  const session = await create();
  assert.equal(session.sessionActive, true);
  assert.deepEqual(session.catalog, catalog);
  const previous = jar.get('MP_SESSION');
  assert.ok(previous);
  assert.equal((await bootstrap()).sessionActive, true);
  await create();
  assert.ok(previous === jar.get('MP_SESSION'), 'Guest must be reused');
  return request;
}

async function problem(response, status) {
  assert.equal(response.status, status);
  assert.match(response.headers.get('content-type'), /^application\/problem\+json/);
  const item = await response.json();
  assert.equal(item.status, status);
  assert.ok(item.code && item.detail);
  assert.ok(!JSON.stringify(item).includes(prompt));
  assert.ok(!JSON.stringify(item).includes('mp-synthetic-'));
}

const owner = await guest();
const stranger = await guest();
await problem(await owner('auth/google', {body: {}}), 503);
await problem(await owner('auth/google', {body: {}, headers: {'X-CSRF-Token': 'bad'}}), 403);
assert.equal((await owner('auth/access', {body: {}})).status, 404);
const valid = { id: randomUUID(), body: payload };
for (const [status, options] of [
  [403, {headers: {'X-CSRF-Token':'bad'}}],
  [403, {headers: {Origin:'http://localhost:9876'}}],
  [403, {headers: {Origin:'https://invalid.example'}}],
  [400, {id: undefined}],
  [400, {id:'invalid'}],
  [400, {body: '{'}],
  [400, {body: {...payload, model:'other'}}],
  [400, {body: {...payload, reasoning:'high'}}],
  [400, {headers: {'X-ModelPort-Key':'mp-synthetic-forbidden'}}],
  [400, {body: {...payload, model:'openai/gpt-5.4-mini'}}],
  [400, {body: {...payload, model:'https://invalid.example'}}],
  [400, {body: {...payload, key:'mp-synthetic-in-body'}}],
  [400, {body: {...payload, extra:true}}],
  [400, {body: {...payload, messages:[{role:'user', content:prompt, extra:true}]}}],
  [400, {body: {...payload, messages:[{role:'system',content:prompt}]}}],
  [400, {body: {...payload, messages:[{role:'user',content:'  '}]}}],
  [400, {body: {...payload, messages:[...payload.messages, ...payload.messages]}}],
  [415, {headers: {'Content-Type':'text/plain'}}],
  [413, {body: JSON.stringify(payload) + ' '.repeat(65536)}],
]) {
  console.log('Checking HTTP', status, Object.keys(options)[0]);
  await problem(await owner('chat/stream', {...valid, ...options}), status);
}

async function stream(cancel = false, body = payload) {
  const id = randomUUID();
  const path = 'chat/' + id + '/cancel';
  const started = performance.now();
  const response = await owner('chat/stream', {id, body});
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  assert.equal(response.headers.get('content-encoding'), null);
  const frames = [];
  const elapsed = [];
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer = (buffer + chunk).replaceAll('\r\n', '\n');
    while (buffer.includes('\n\n')) {
      const boundary = buffer.indexOf('\n\n');
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const type = /^event: *(.*)$/m.exec(frame)?.[1];
      const data = JSON.parse(/^data: *(.*)$/m.exec(frame)[1]);
      frames.push([type, data]);
      elapsed.push(Math.round(performance.now() - started));
      if (frames.length === 1) {
        await problem(await stranger(path), 404);
        await problem(await owner('chat/stream', {id, body}), 409);
      }
      if (cancel && frames.length === 2) assert.equal((await owner(path)).status, 204);
    }
  }
  console.log(id, frames.map(([name], i) => name + '@' + elapsed[i] + 'ms').join(' '));
  const example = events('success');
  assert.deepEqual(frames[0], ['start', { requestId: id, model: 'demo' }]);
  assert.deepEqual(frames[1], example[1]);
  assert.deepEqual(frames.at(-1), cancel ? ['done', {reason:'canceled'}] : example.at(-1));
  const deltas = frames.slice(1, -1);
  assert.ok(deltas.every(([type, data]) => type === 'delta' && typeof data.text === 'string' && data.text));
  assert.equal(buffer, '');
  if (!cancel) {
    assert.match(deltas.map(([, data]) => data.text).join(''), /^Lorem ipsum\b[\s\S]+\.$/);
    assert.ok(deltas.length >= 6 && elapsed.at(-2) - elapsed[1] > 400, 'buffered deltas');
  }
  assert.equal((await owner(path)).status, 204);
  await problem(await owner('chat/stream', {id, body}), 409);
  outcomes[cancel ? 'canceled' : 'completed'].push(id);
}
await stream();
await stream(true);
// Terminate a second stream at the transport layer, with no cancel POST.
// The next full reply leaves enough time for Tomcat to observe the disconnect.
const abort = new AbortController();
const disconnected = randomUUID();
const dropped = await owner('chat/stream', { id: disconnected, body: payload, signal: abort.signal });
assert.equal(dropped.status, 200);
assert.match(new TextDecoder().decode((await dropped.body.getReader().read()).value), /event: *start/);
abort.abort();
outcomes.canceled.push(disconnected);
await stream(false, {model:'demo', messages:[...payload.messages,
  {role:'assistant', content:'Prior response'}, {role:'user', content:prompt + ' second'}]});
await writeFile('/results/http.json', JSON.stringify(outcomes));
console.log('Direct streaming, validation, guest isolation, idempotency and stop passed');

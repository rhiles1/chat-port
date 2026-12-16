import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'http://localhost:8080';
const inbox = 'http://mailpit:8025/api/v1/';

// Use only isolated Compose networks and synthetic data. Never print sign-in messages.
async function client() {
  const cookies = new Map();
  let boot;
  async function call(path, status, body, extra) {
    const headers = {
      Cookie: [...cookies.entries()].map(([key, value]) => key + '=' + value).join('; '),
      Origin: origin,
      ...boot?.account && { 'X-ModelPort-Account': boot.account.id },
      ...body && { 'Content-Type': 'application/json', 'X-CSRF-Token': boot.csrfToken },
      ...extra
    };
    const r = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET', headers, redirect: 'error',
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000)
    });
    assert.equal(r.status, status, path + ' returned ' + r.status);
    for (const line of r.headers.getSetCookie()) {
      const [key, value] = line.split(';')[0].split('=');
      if (value) cookies.set(key, value);
      else cookies.delete(key);
    }
    if (status === 204 || status === 202) return;
    return r.json();
  }
  boot = await call('bootstrap', 200);
  assert(boot.localMail && boot.authEnabled && !boot.account);
  assert.equal(boot.googleEnabled, false);
  const email = randomUUID() + '@example.test';
  await call('auth/request', 202, { email });
  let message;
  for (let i = 0; i < 40 && !message; i++) {
    const { messages } = await (await fetch(inbox + 'messages')).json();
    message = messages.find(m => m.To.some(t => t.Address === email));
    if (!message) await delay(150);
  }
  assert(message, 'No email in isolated inbox');
  const { Text } = await (await fetch(inbox + 'message/' + message.ID)).json();
  const code = Text.match(/\b[0-9]{6}\b/)?.[0];
  assert(code, 'Missing code');
  boot = await call('auth/verify', 200, { email, code });
  assert(boot.account.email === email);
  return { call, id: boot.account.id };
}

const [alice, bob] = await Promise.all([client(), client()]);
assert.notEqual(alice.id, bob.id);
const save = 'conversations/save';
const remove = 'conversations/delete';
const clear = 'conversations/clear';
const title = 'Account ownership test';
const id = randomUUID();
const turn = { user: 'A question', reply: 'Sample data', state: 'complete' };
const chat = { id, title, archived: false, version: 0, turns: [turn] };
const first = await alice.call(save, 200, chat);
assert.equal(first.version, 1);
assert.deepEqual(first.turns, [turn]);
assert.equal((await bob.call('conversations', 200)).length, 0);
const stale = { 'X-ModelPort-Account': alice.id };
await bob.call('conversations', 401, undefined, stale);
await bob.call(save, 401, first, stale);
await bob.call(save, 409, first);
await bob.call(remove, 409, { id, version: 1 });
await alice.call(remove, 403, { id, version: 1 }, { 'X-CSRF-Token': 'wrong' });
await alice.call(clear, 403, {}, { Origin: 'https://unrelated.invalid' });
await alice.call(save, 400, { ...first, turns: [{ ...turn, state: 'pending' }] });
await alice.call(save, 400, { ...first, title: '\u0000' });
await alice.call(save, 400, { ...first, turns: [] });
await alice.call(save, 400, { ...first, turns: Array(501).fill(turn) });
await alice.call(save, 413, { ...first, turns: Array(18).fill({ ...turn, reply: 'a'.repeat(62000) }) });
const long = [{ ...turn, reply: 'b'.repeat(40000) }, { ...turn, reply: 'c'.repeat(40000) }];
const next = await alice.call(save, 200, { ...first, title: 'Updated', archived: true, turns: long });
assert.equal(next.version, 2);
await alice.call(save, 409, first);
await alice.call(remove, 409, { id, version: 1 });
const own = await bob.call(save, 200, { ...chat, title: 'Different owner' });
assert.equal(own.version, 1);
await bob.call(clear, 204, {});
assert.deepEqual(await bob.call('conversations', 200), []);
const [stored] = await alice.call('conversations', 200);
assert(stored.archived && stored.title === 'Updated' && stored.turns[1].reply === long[1].reply);
await alice.call(remove, 204, { id, version: 2 });
await alice.call(save, 409, next);
assert.deepEqual(await alice.call('conversations', 200), []);
console.log('Verified scoped reads and writes, 80 KiB saves, CSRF, shape validation, quotas and version conflicts.');

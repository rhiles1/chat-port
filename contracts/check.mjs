import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

export function events(name) {
  const raw = readFileSync(new URL(name + '.sse', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  assert.ok(raw.endsWith('\n\n'));
  return raw.trimEnd().split('\n\n').map(frame => {
    const [, type, data] = /^event: (\w+)\ndata: (.+)$/.exec(frame);
    return [type, JSON.parse(data)];
  });
}
const first = ['start', { requestId: 'b1c32ec7-f769-49ab-9940-bc43f3a1b46c', model: 'demo' }];
const demo = events('success');
assert.deepEqual(demo[0], first);
assert.deepEqual(demo.at(-1), ['done', {reason: 'stop'}]);
assert.ok(demo.slice(1, -1).every(([type, data]) => type === 'delta' && typeof data.text === 'string'));
assert.match(demo.slice(1, -1).map(([, data]) => data.text).join(''), /^Lorem ipsum\b[\s\S]+\.$/);
const failed = events('failure');
assert.deepEqual(failed, [first, ['error', {code:'stream_failed', detail:'The reply was interrupted.'}]]);
console.log('Both SSE fixtures passed');

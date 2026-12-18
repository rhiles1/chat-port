import { afterEach, describe, expect, it, vi } from 'vitest';
import { keyProblem, Model, Models, RemoteRequest } from './models';
import { Bootstrap, ReplyRequest } from './stream';
import { demo } from './providers.fixture';

const first: Model = { id: 'openai/test', provider: 'openai', name: 'OpenAI test', reasoning: ['low', 'high'] };
const second: Model = { id: 'anthropic/test', provider: 'anthropic', name: 'Anthropic test', reasoning: [] };
const guest: Bootstrap = { ...demo, sessionActive: false, csrfToken: 'unit', catalog: [first, second] };
const key = 'synthetic-openai-0000';
const live: RemoteRequest = { key, model: first.id, provider: first.provider };
const messages = [{ role: 'user' as const, content: 'example' }];

function stream(request: ReplyRequest, parts: string[], model = first.id): Response {
  const frame = (event: string, payload: unknown) => 'event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n';
  return new Response(frame('start', { requestId: request.id, model }) +
    parts.map(text => frame('delta', { text })).join('') + frame('done', { reason: 'stop' }));
}

function requests() {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe('tab-only provider choices', () => {
  it('selects models without keys and limits reasoning to the selected model', () => {
    const models = new Models();
    models.update(guest.catalog);
    models.select(first);
    models.effort.set('high');
    expect(models.request()).toBeUndefined();
    models.use('openai', key);
    expect(models.request()).toEqual({ ...live, reasoning: 'high' });
    expect(JSON.stringify(models)).not.toContain(key);
    models.select(second);
    expect(models.levels()).toEqual([]);
    expect(models.effort()).toBe('');
    expect(models.request()).toBeUndefined();
    models.use('anthropic', 'synthetic-anthropic');
    expect(models.request()?.provider).toBe('anthropic');
    models.forget('anthropic');
    expect(models.request()).toBeUndefined();
    models.select(first);
    expect(models.request()).toEqual(live);
    models.reset();
    expect(models.connected().size).toBe(0);
    expect(models.request()).toBeUndefined();
  });

  it('only reuses permission for a matching chat version and key', () => {
    const models = new Models();
    models.update(guest.catalog);
    models.use('openai', key);
    const chat = { id: 'chat', turns: [], title: 'Chat', version: 2, updated: 2 };
    models.remember(chat);
    expect(models.previous(chat)).toEqual(first);
    expect(models.previous({ ...chat, version: 3 })).toBeNull();
    expect(models.previous({ ...chat, updated: 3 })).toBeNull();
    models.use('openai', 'synthetic-replacement');
    expect(models.previous(chat)).toBeNull();
    models.remember(chat);
    models.forget('openai');
    expect(models.previous(chat)).toBeNull();
  });

  it('catches pasted secrets and malformed or mismatched keys', () => {
    const models = new Models();
    models.update(guest.catalog);
    models.use('openai', key);
    expect(models.containsKey('Here is ' + key)).toBe(true);
    expect(models.containsKey('sk-' + 't'.repeat(42))).toBe(true);
    expect(models.containsKey('What is an API key?')).toBe(false);
    expect(models.containsKey('task-explain-this-example')).toBe(false);
    for (const value of ['short', 'A'.repeat(513), 'not valid', 'sk-ant-example', 'AIza-test', 'AQ.synthetic']) {
      expect(keyProblem('openai', value)).toBeTruthy();
    }
    expect(keyProblem('anthropic', 'sk-example')).toBeTruthy();
    expect(keyProblem('google', 'AQ.synthetic')).toBe('');
    expect(keyProblem('google', 'newprefix.1')).toBe('');
  });
});

describe('private stream transport', () => {
  it.each([undefined, 'low'])('sends a key and reasoning (%s) only to same-origin live streams', async reasoning => {
    const http = requests();
    const request = new ReplyRequest();
    http.mockResolvedValueOnce(Response.json({ ...guest, sessionActive: true }));
    http.mockResolvedValueOnce(stream(request, ['Two ', 'parts']));
    http.mockResolvedValueOnce(new Response(null, { status: 204 }));
    let output = '';
    await request.run(messages, text => output += text, guest, vi.fn(), { ...live, reasoning });
    await request.stop();
    expect(output).toBe('Two parts');
    expect(http.mock.calls.map(([url]) => url)).toEqual([
      '/api/sessions/guest', '/api/chat/stream', '/api/chat/' + request.id + '/cancel'
    ]);
    for (const [url, init] of http.mock.calls) {
      expect(url).not.toContain(key);
      expect(String(init.body)).not.toContain(key);
      const headers = new Headers(init.headers);
      if (url === '/api/chat/stream') {
        expect(init).toMatchObject({ method: 'POST', redirect: 'error', mode: 'same-origin' });
        expect(JSON.parse(String(init.body))).toStrictEqual({ messages, model: first.id, ...(reasoning ? { reasoning } : {}) });
        expect(headers.get('X-ModelPort-Key')).toBe(key);
      } else expect(headers.has('X-ModelPort-Key')).toBe(false);
    }
  });

  it('keeps a selected keyless model on demo without reasoning or a key header', async () => {
    const http = requests();
    const request = new ReplyRequest();
    const models = new Models();
    models.update(guest.catalog);
    models.select(first);
    models.effort.set('high');
    http.mockResolvedValueOnce(stream(request, ['Lorem ipsum'], 'demo'));
    await request.run(messages, vi.fn(), { ...guest, sessionActive: true }, vi.fn(), models.request());
    const init = http.mock.calls[0][1];
    expect(new Headers(init.headers).has('X-ModelPort-Key')).toBe(false);
    expect(JSON.parse(String(init.body))).toStrictEqual({ messages, model: 'demo' });
  });

  it('refuses a missing model, mismatched provider, unsupported effort or leaked key without sending', async () => {
    const http = requests();
    const input = { ...guest, sessionActive: true };
    for (const remote of [{ ...live, model: 'openai/missing' }, { ...live, model: second.id }, { ...live, reasoning: 'custom' }]) {
      await expect(new ReplyRequest().run(messages, vi.fn(), input, vi.fn(), remote)).rejects.toThrow('model is unavailable');
    }
    await expect(new ReplyRequest().run([{ role: 'user', content: key }], vi.fn(), input, vi.fn(), live)).rejects.toThrow('Remove the API key');
    expect(http).not.toHaveBeenCalled();
  });

  it('does not expose keys echoed across delta boundaries', async () => {
    const http = requests();
    const request = new ReplyRequest();
    const output: string[] = [];
    http.mockResolvedValueOnce(stream(request, ['Here is ', ...key.split('')]));
    await expect(request.run(messages, text => output.push(text), { ...guest, sessionActive: true }, vi.fn(), live))
      .rejects.toThrow('sensitive reply');
    expect(output.join('')).toBe('Here is ');
  });

  it.each([
    ['invalid_key', 'API key'], ['provider_quota', 'quota'], ['provider_unavailable', 'provider is unavailable'],
    ['model_unavailable', 'model is unavailable'], ['provider_rejected', 'rejected this request'], ['stream_failed', 'interrupted']
  ])('maps %s to a safe message without replay', async (code, expected) => {
    const http = requests();
    const request = new ReplyRequest();
    const detail = 'untrusted ' + key;
    http.mockResolvedValueOnce(new Response('event: error\ndata: ' + JSON.stringify({ code, detail }) + '\n\n'));
    const attempt = request.run(messages, vi.fn(), { ...guest, sessionActive: true }, vi.fn(), live);
    await expect(attempt).rejects.toThrow(expected);
    await expect(attempt).rejects.not.toThrow(key);
    expect(http).toHaveBeenCalledTimes(1);
  });
});

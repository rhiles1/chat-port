import { afterEach, describe, expect, it, vi } from 'vitest';
import { demo } from './providers.fixture';
import { ReplyRequest } from './stream';
import { verifyBrowser } from './turnstile';

const sdkUrl = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const sdk = () => document.querySelector<HTMLScriptElement>('script[src="' + sdkUrl + '"]');
const guest = { ...demo, sessionActive: false, csrfToken: 'unit', turnstileSiteKey: 'site-key' };
const messages = [{ role: 'user' as const, content: 'Test' }];

afterEach(() => {
  vi.unstubAllGlobals();
  sdk()?.remove();
});

describe('guest verification', () => {
  it('loads the explicit SDK on demand and removes a compact challenge after success', async () => {
    const element = document.createElement('div');
    const pending = verifyBrowser(element, 'site-key', new AbortController().signal, 'guest');
    const script = sdk();
    expect(script).not.toBeNull();
    const render = vi.fn<NonNullable<Window['turnstile']>['render']>((host, options) => {
      host.append(document.createElement('div'));
      options.callback('token');
      return 'challenge';
    });
    const remove = vi.fn();
    vi.stubGlobal('turnstile', { render, remove });
    script!.dispatchEvent(new Event('load'));
    expect(await pending).toBe('token');
    expect(render).toHaveBeenCalledWith(element, expect.objectContaining({
      sitekey: 'site-key', action: 'guest', appearance: 'interaction-only',
      size: 'compact', retry: 'never', 'response-field': false
    }));
    expect(remove).toHaveBeenCalledWith('challenge');
    expect(element.childNodes.length).toBe(0);
  });

  it('removes the script on load failure and permits a fresh attempt', async () => {
    const element = document.createElement('div');
    const abort = new AbortController();
    const pending = verifyBrowser(element, 'site-key', abort.signal, 'guest');
    sdk()!.dispatchEvent(new Event('error'));
    await expect(pending).rejects.toThrow('verification failed');
    expect(sdk()).toBeNull();
    const next = verifyBrowser(element, 'site-key', abort.signal, 'guest');
    expect(sdk()).not.toBeNull();
    abort.abort();
    await expect(next).rejects.toMatchObject({ name: 'AbortError' });
    expect(sdk()).toBeNull();
  });

  it('removes an active challenge on stop', async () => {
    const remove = vi.fn();
    vi.stubGlobal('turnstile', { render: () => 'challenge', remove });
    const abort = new AbortController();
    const pending = verifyBrowser(document.createElement('div'), 'site-key', abort.signal, 'guest');
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(remove).toHaveBeenCalledWith('challenge');
  });

  it.each([
    { sessionActive: true, turnstileSiteKey: 'site-key' },
    { sessionActive: false, turnstileSiteKey: null },
    { sessionActive: false, turnstileSiteKey: undefined },
    { sessionActive: false, turnstileSiteKey: 'site-key' }
  ])('sends a token only to new protected guest creation for %j', async info => {
    const request = new ReplyRequest();
    const verify = vi.fn(async () => 'one-use');
    const http = vi.fn(async (url: string, _options: RequestInit) => {
      if (url === '/api/sessions/guest') return Response.json({ ...guest, sessionActive: true });
      return new Response('event: start\ndata: {"model":"demo","requestId":"' + request.id +
        '"}\n\nevent: delta\ndata: {"text":"ok"}\n\nevent: done\ndata: {"reason":"stop"}\n\n');
    });
    vi.stubGlobal('fetch', http);
    expect(await request.run(messages, () => {}, { ...guest, ...info }, verify)).toBe('complete');
    const needsCheck = !info.sessionActive && !!info.turnstileSiteKey;
    expect(verify).toHaveBeenCalledTimes(needsCheck ? 1 : 0);
    expect(http).toHaveBeenCalledTimes(info.sessionActive ? 1 : 2);
    for (const [url, options] of http.mock.calls) {
      const headers = new Headers(options.headers);
      expect(headers.get('X-CSRF-Token')).toBe('unit');
      expect(headers.get('X-Turnstile-Token')).toBe(
        url === '/api/sessions/guest' && needsCheck ? 'one-use' : null
      );
      expect(String(options.body)).not.toContain('one-use');
    }
  });

  it('reports a rejected challenge without posting a message or replaying', async () => {
    const http = vi.fn(async () => Response.json({ code: 'verification_failed' }, { status: 403 }));
    vi.stubGlobal('fetch', http);
    const pending = new ReplyRequest().run(messages, () => {}, guest, async () => 'one-use');
    await expect(pending).rejects.toThrow('verification failed');
    expect(http).toHaveBeenCalledTimes(1);
  });
});

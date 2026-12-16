import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fits, Workspace } from './account';
import { AccountDialog } from './account-dialog';
import { Chat, HistoryStore } from './history';
import { demo } from './providers.fixture';
import { Account, Bootstrap, ReplyRequest, SessionExpired } from './stream';

const alice: Account = {
  id: '819a179f-fd4e-4d20-b799-ec140bab4ace',
  displayName: 'Alice', email: 'a@example.test', theme: 'dark'
};
const bob: Account = { ...alice, id: '8a772a15-dd4e-4dd0-89c7-d462759b194a', displayName: 'Bob' };
const guest: Bootstrap = { ...demo, authEnabled: true, sessionActive: false, csrfToken: 'guest' };
const signed: Bootstrap = { ...guest, sessionActive: true, account: alice, csrfToken: 'fresh' };
const chat: Chat = {
  id: '4746e65f-7196-4453-a31e-51ca17cdc8b1', title: 'Private', updated: 10,
  turns: [{ user: 'User text', reply: 'Assistant text', state: 'complete' }]
};

async function guestChats() {
  const history = new HistoryStore();
  await history.load();
  return history.chats();
}

function requests() {
  const http = vi.fn<(url: string, options: RequestInit) => Promise<Response>>();
  vi.stubGlobal('fetch', http);
  return http;
}

describe('account history', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    sessionStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('isolates guest, signed-in and switched accounts through logout', async () => {
    const http = requests();
    const store = new Workspace();
    await store.apply(guest);
    store.select(chat.id);
    await store.save(chat);
    expect(http).not.toHaveBeenCalled();

    http.mockResolvedValueOnce(Response.json([]));
    await store.apply(signed);
    expect(store.chats()).toEqual([]);
    expect(store.current()).toBeUndefined();
    expect(http).toHaveBeenCalledTimes(1);
    expect(http.mock.calls[0][0]).toBe('/api/conversations');
    expect(http.mock.calls[0][1].headers).toEqual({ 'X-ModelPort-Account': alice.id });

    const server = { ...chat, title: 'Alice only', id: crypto.randomUUID(), version: 1 };
    http.mockResolvedValueOnce(Response.json(server));
    store.select(server.id);
    await store.save({ ...server, version: 0 });
    expect(store.current()?.version).toBe(1);
    expect(JSON.stringify(sessionStorage)).not.toContain('Alice only');
    expect(await guestChats()).toEqual([chat]);

    http.mockResolvedValueOnce(Response.json([]));
    await store.apply({ ...signed, account: bob });
    expect(store.chats()).toEqual([]);
    expect(store.current()).toBeUndefined();
    await store.apply(guest);
    expect(store.current()).toEqual(chat);
  });

  it('sends only terminal turns with a version, CSRF and the expected owner', async () => {
    const http = requests();
    const store = new Workspace();
    http.mockResolvedValueOnce(Response.json([]));
    await store.apply(signed);
    await store.save({ ...chat, turns: [{ ...chat.turns[0], state: 'pending' }] });
    expect(http).toHaveBeenCalledTimes(1);
    http.mockResolvedValueOnce(Response.json({ ...chat, version: 1 }));
    await store.save({ ...chat, turns: [{ ...chat.turns[0], error: 'transient' }] });
    const [url, options] = http.mock.calls[1];
    expect(url).toBe('/api/conversations/save');
    expect(options.headers).toMatchObject({ 'X-ModelPort-Account': alice.id, 'X-CSRF-Token': 'fresh' });
    expect(JSON.parse(String(options.body))).toEqual({
      id: chat.id, title: chat.title, archived: false, turns: chat.turns, version: 0
    });
    http.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await store.remove(chat.id);
    expect(JSON.parse(String(http.mock.calls[2][1].body))).toEqual({ id: chat.id, version: 1 });
    expect(store.chats()).toEqual([]);
  });

  it('retains unsaved changes for manual conflict resolution and never writes them locally', async () => {
    const http = requests();
    const store = new Workspace();
    http.mockResolvedValueOnce(Response.json([{ ...chat, version: 2 }]));
    await store.apply(signed);
    http.mockResolvedValueOnce(new Response(null, { status: 409 }));
    const mine = { ...chat, title: 'My edit', version: 2 };
    await store.save(mine);
    expect(store.unsaved()).toEqual(mine);
    expect(store.syncError()).toContain('Another device');
    expect(http).toHaveBeenCalledTimes(2);
    expect(await guestChats()).toEqual([]);

    http.mockImplementationOnce(async (_path, options) =>
      Response.json({ ...JSON.parse(String(options.body)), version: 1, updated: 11 }));
    await store.saveCopy();
    expect(store.current()?.id).not.toBe(chat.id);
    expect(store.current()?.title).toBe('My edit (copy)');
    expect(JSON.parse(String(http.mock.calls[2][1].body)).version).toBe(0);
  });

  it('previews immediately and persists just the latest queued appearance', async () => {
    const http = requests();
    const store = new Workspace();
    http.mockResolvedValueOnce(Response.json([]));
    await store.apply(signed);
    await store.setTheme('dark');
    expect(http).toHaveBeenCalledTimes(1);

    let finish!: (response: Response) => void;
    http.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const save = store.setTheme('light');
    expect(store.theme()).toBe('light');
    expect(store.savingTheme()).toBe(true);
    await store.setTheme('dark');
    await store.setTheme('system');
    expect(store.theme()).toBe('system');
    expect(http).toHaveBeenCalledTimes(2);

    http.mockResolvedValueOnce(Response.json({ ...signed, account: { ...alice, theme: 'system' } }));
    finish(Response.json({ ...signed, account: { ...alice, theme: 'light' } }));
    await save;
    expect(http.mock.calls.slice(1).map(([, options]) => JSON.parse(String(options.body)).theme))
      .toEqual(['light', 'system']);
    expect(store.account()).toEqual({ ...alice, theme: 'system' });
    expect(store.savingTheme()).toBe(false);
  });

  it('discards a delayed appearance update and pending choices after switching accounts', async () => {
    const http = requests();
    const store = new Workspace();
    http.mockResolvedValueOnce(Response.json([]));
    await store.apply(signed);
    let finish!: (response: Response) => void;
    http.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const save = store.setTheme('light');
    await store.setTheme('system');
    http.mockResolvedValueOnce(Response.json([]));
    await store.apply({ ...signed, account: bob });
    finish(Response.json({ ...signed, account: { ...alice, theme: 'light' } }));
    await save;
    expect(store.account()).toEqual(bob);
    expect(store.theme()).toBe('dark');
    expect(store.savingTheme()).toBe(false);
    expect(http.mock.calls.filter(([url]) => url === '/api/account')).toHaveLength(1);
  });

  it('keeps the dialog open and restores the saved appearance if saving fails', async () => {
    TestBed.configureTestingModule({ imports: [AccountDialog], providers: [Workspace] });
    const http = requests();
    const store = TestBed.inject(Workspace);
    http.mockResolvedValueOnce(Response.json([]));
    await store.apply(signed);
    const fixture = TestBed.createComponent(AccountDialog);
    const dialog = fixture.componentInstance;
    dialog.step.set('profile');
    await fixture.whenStable();
    const panel = (fixture.nativeElement as HTMLElement).querySelector('dialog')!;
    panel.open = true;
    expect(panel.querySelector('input')).toBeNull();
    expect(panel.textContent).not.toMatch(/save changes|display name|copy guest chats/i);
    http.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await dialog.chooseTheme('light');
    await fixture.whenStable();
    expect(panel.open).toBe(true);
    expect(store.theme()).toBe('dark');
    expect(panel.querySelector('[role="alert"]')?.textContent).toContain('Couldn’t save');
    http.mockResolvedValueOnce(Response.json({ ...signed, account: { ...alice, theme: 'light' } }));
    await dialog.chooseTheme('light');
    await fixture.whenStable();
    expect(panel.querySelector('[role="alert"]')).toBeNull();
    expect(store.theme()).toBe('light');
    expect(panel.open).toBe(true);
  });

  it('ignores a previous owner’s slow response', async () => {
    const http = requests();
    const store = new Workspace();
    let finish!: (response: Response) => void;
    http.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const load = store.apply(signed);
    http.mockResolvedValueOnce(Response.json([]));
    await store.apply({ ...signed, account: bob });
    finish(Response.json([chat]));
    await load;
    expect(store.owner()).toBe(bob.id);
    expect(store.chats()).toEqual([]);
  });

  it('enforces the byte cap as well as the turn cap', () => {
    expect(fits({ ...chat, turns: Array(500).fill(chat.turns[0]) })).toBe(true);
    expect(fits({ ...chat, turns: Array(501).fill(chat.turns[0]) })).toBe(false);
    expect(fits({ ...chat, turns: Array(100).fill({ ...chat.turns[0], reply: '🍏'.repeat(3000) }) })).toBe(false);
  });

  it.each([
    ['library_full', 'account storage is full'],
    ['payload_too_large', 'chat exceeds the 1 MiB limit']
  ])('distinguishes %s without retrying or losing the in-memory copy', async (code, reason) => {
    const http = requests();
    const store = new Workspace();
    http.mockResolvedValueOnce(Response.json([]));
    await store.apply(signed);
    http.mockResolvedValueOnce(Response.json({ code }, { status: 413 }));
    await store.save(chat);
    expect(store.syncError()).toContain(reason);
    expect(store.unsaved()).toEqual(chat);
    expect(store.canCopy()).toBe(false);
    expect(http).toHaveBeenCalledTimes(2);
  });

  it('uses the existing CSRF token for sign-in and the rotated token for account settings', async () => {
    const http = requests();
    const store = new Workspace();
    await store.apply(guest);
    http.mockResolvedValueOnce(new Response(null, { status: 202 }));
    await store.requestCode(alice.email);
    http.mockResolvedValueOnce(Response.json(signed));
    const info = await store.verify(alice.email, '012345');
    expect(http.mock.calls[0][0]).toBe('/api/auth/request');
    expect(http.mock.calls[1][0]).toBe('/api/auth/verify');
    expect(JSON.parse(String(http.mock.calls[1][1].body))).toEqual({ email: alice.email, code: '012345' });
    expect(http.mock.calls[1][1].headers).toMatchObject({ 'X-CSRF-Token': 'guest' });
    http.mockResolvedValueOnce(Response.json([]));
    await store.apply(info);
    http.mockResolvedValueOnce(Response.json({ ...signed, account: { ...alice, theme: 'system' } }));
    await store.setTheme('system');
    expect(http.mock.calls[3][0]).toBe('/api/account');
    expect(http.mock.calls[3][1].headers).toMatchObject({
      'X-CSRF-Token': 'fresh', 'X-ModelPort-Account': alice.id
    });
    expect(JSON.parse(String(http.mock.calls[3][1].body))).toEqual({ displayName: alice.displayName, theme: 'system' });
  });

  it.each([true, false])('starts Google sign-in independently of email support (%s)', async authEnabled => {
    TestBed.configureTestingModule({ imports: [AccountDialog], providers: [Workspace] });
    const http = requests();
    const store = TestBed.inject(Workspace);
    await store.apply({ ...guest, authEnabled, googleEnabled: true });
    const fixture = TestBed.createComponent(AccountDialog);
    await fixture.whenStable();
    const ui = fixture.nativeElement as HTMLElement;
    expect(ui.querySelector('h2')?.textContent).toBe('Sign in');
    expect(ui.textContent).not.toMatch(/invite|guest|sync chats|cloudflare/i);
    expect(ui.querySelector('[data-testid="google-sign-in"] img')?.getAttribute('alt')).toBe('Sign in with Google');
    expect(!!ui.querySelector('[data-testid="request-code"]')).toBe(authEnabled);
    if (authEnabled) {
      expect(ui.querySelector('.divider')?.textContent).toBe('or');
      expect(ui.querySelector('[data-testid="email"]')?.getAttribute('placeholder')).toBe('Email address');
    }
    expect(ui.querySelector('[href="/privacy"]')).toBeTruthy();
    const url = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test';
    http.mockResolvedValueOnce(Response.json({ url }));
    expect(await store.google()).toBe(url);
    expect(http.mock.calls[0][0]).toBe('/api/auth/google');
    expect(http.mock.calls[0][1]).toMatchObject({
      method: 'POST', body: '{}', headers: { 'X-CSRF-Token': 'guest' }
    });
  });

  it.each([
    'http://accounts.google.com/o/oauth2/v2/auth',
    'https://accounts.google.com.evil.example/o/oauth2/v2/auth',
    'https://accounts.google.com:4000/o/oauth2/v2/auth',
    'https://accounts.google.com/redirect',
    'https://user@accounts.google.com/o/oauth2/v2/auth',
    'https://accounts.google.com/o/oauth2/v2/auth#fragment',
    'javascript:alert(1)', null
  ])('rejects an unexpected Google destination %j', async url => {
    const http = requests();
    const store = new Workspace();
    await store.apply({ ...guest, googleEnabled: true });
    http.mockResolvedValueOnce(Response.json({ url }));
    await expect(store.google()).rejects.toThrow('safely');
  });

  it('verifies a fresh email token on request and resend without reusing it for code entry', async () => {
    TestBed.configureTestingModule({ imports: [AccountDialog], providers: [Workspace] });
    const http = requests();
    const store = TestBed.inject(Workspace);
    await store.apply({ ...guest, turnstileSiteKey: 'site-key' });
    expect(() => store.requestCode(alice.email)).toThrow('browser verification');
    expect(http).not.toHaveBeenCalled();
    let count = 0;
    const render = vi.fn<NonNullable<Window['turnstile']>['render']>((element, options) => {
      options.callback('token-' + ++count);
      return 'challenge-' + count;
    });
    const remove = vi.fn();
    vi.stubGlobal('turnstile', { render, remove });
    const fixture = TestBed.createComponent(AccountDialog);
    await fixture.whenStable();
    const dialog = fixture.componentInstance;
    const panel = (fixture.nativeElement as HTMLElement).querySelector('dialog')!;
    panel.open = true;
    dialog.email.set(alice.email);
    for (let i = 1; i <= 2; i++) {
      http.mockResolvedValueOnce(new Response(null, { status: 202 }));
      dialog.requestCode();
      await vi.waitFor(() => expect(dialog.busy()).toBe(false));
      expect(dialog.step()).toBe('code');
      expect(render.mock.calls[i - 1][1]).toMatchObject({ action: 'email', sitekey: 'site-key' });
      expect(remove).toHaveBeenCalledWith('challenge-' + i);
      const [path, options] = http.mock.calls[i - 1];
      expect(path).toBe('/api/auth/request');
      expect(options.headers).toMatchObject({ 'X-Turnstile-Token': 'token-' + i, 'X-CSRF-Token': 'guest' });
      expect(JSON.parse(String(options.body))).toEqual({ email: alice.email });
    }
    http.mockResolvedValueOnce(Response.json(signed));
    await store.verify(alice.email, '012345');
    expect(http.mock.calls[2][1].headers).not.toHaveProperty('X-Turnstile-Token');
  });

  it.each([
    { status: 503, code: 'mail_unavailable', googleEnabled: true, message: 'Email is unavailable. Try again or sign in with Google.' },
    { status: 503, code: 'mail_unavailable', googleEnabled: false, message: 'Email is unavailable. Try again later.' },
    { status: 429, code: 'rate_limited', googleEnabled: true, message: 'Too many attempts. Please wait and try again.' }
  ])('preserves the address after $status with Google=$googleEnabled and waits for retry',
    async ({ status, code, googleEnabled, message }) => {
      TestBed.configureTestingModule({ imports: [AccountDialog], providers: [Workspace] });
      const http = requests();
      const store = TestBed.inject(Workspace);
      await store.apply({ ...guest, googleEnabled });
      const fixture = TestBed.createComponent(AccountDialog);
      await fixture.whenStable();
      const dialog = fixture.componentInstance;
      const panel = (fixture.nativeElement as HTMLElement).querySelector('dialog')!;
      panel.open = true;
      dialog.email.set(alice.email);
      http.mockResolvedValueOnce(Response.json({ code }, { status }));
      dialog.submit();
      await vi.waitFor(() => expect(dialog.busy()).toBe(false));
      await fixture.whenStable();
      expect(dialog.step()).toBe('email');
      expect(panel.querySelector('[role="alert"]')?.textContent).toBe(message);
      expect(panel.querySelector<HTMLInputElement>('[data-testid="email"]')?.value).toBe(alice.email);
      expect(panel.querySelector<HTMLButtonElement>('[data-testid="request-code"]')?.disabled).toBe(false);
      expect(http).toHaveBeenCalledTimes(1);

      http.mockResolvedValueOnce(new Response(null, { status: 202 }));
      dialog.submit();
      await vi.waitFor(() => expect(dialog.busy()).toBe(false));
      await fixture.whenStable();
      expect(dialog.step()).toBe('code');
      expect(panel.querySelector('[role="alert"]')).toBeNull();
      expect(panel.textContent).toContain('10 minutes');
      expect(panel.textContent).not.toMatch(/invit/i);
      expect(panel.querySelector('[data-testid="code"]')?.getAttribute('aria-label')).toBe('Verification code');
      expect(http).toHaveBeenCalledTimes(2);
    });

  it('keeps an email challenge failure recoverable without automatically requesting another code', async () => {
    const http = requests();
    const store = new Workspace();
    await store.apply({ ...guest, turnstileSiteKey: 'site-key' });
    http.mockResolvedValueOnce(Response.json({ code: 'verification_failed' }, { status: 403 }));
    await expect(store.requestCode(alice.email, 'expired')).rejects.toThrow('Browser verification failed');
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('cancels an interactive email check when returning to guest chat', async () => {
    TestBed.configureTestingModule({ imports: [AccountDialog], providers: [Workspace] });
    const http = requests();
    const store = TestBed.inject(Workspace);
    await store.apply({ ...guest, turnstileSiteKey: 'site-key' });
    const remove = vi.fn();
    vi.stubGlobal('turnstile', { render: () => 'email-challenge', remove });
    const fixture = TestBed.createComponent(AccountDialog);
    await fixture.whenStable();
    const dialog = fixture.componentInstance;
    dialog.email.set(alice.email);
    dialog.requestCode();
    expect(dialog.verifying()).toBe(true);
    dialog.close();
    await vi.waitFor(() => expect(dialog.busy()).toBe(false));
    expect(remove).toHaveBeenCalledWith('email-challenge');
    expect(dialog.verifying()).toBe(false);
    expect(dialog.email()).toBe('');
    expect(dialog.error()).toBe('');
    expect(http).not.toHaveBeenCalled();
  });

  it('ends only the ModelPort session', async () => {
    TestBed.configureTestingModule({ imports: [AccountDialog], providers: [Workspace] });
    const assign = vi.fn();
    vi.stubGlobal('location', { hostname: 'chat.example', assign });
    const http = requests();
    const store = TestBed.inject(Workspace);
    http.mockResolvedValueOnce(Response.json([]));
    await store.apply(signed);
    const fixture = TestBed.createComponent(AccountDialog);
    const dialog = fixture.componentInstance;
    dialog.step.set('profile');
    await fixture.whenStable();
    const ui = fixture.nativeElement as HTMLElement;
    expect(ui.querySelector('[data-testid="logout"]')).toBeTruthy();
    http.mockResolvedValueOnce(new Response(null, { status: 503 }));
    dialog.logout();
    await vi.waitFor(() => expect(dialog.busy()).toBe(false));
    expect(assign).not.toHaveBeenCalled();
    http.mockResolvedValueOnce(Response.json(guest));
    dialog.logout();
    await vi.waitFor(() => expect(dialog.busy()).toBe(false));
    expect(http.mock.calls[2][0]).toBe('/api/auth/logout');
    expect(http.mock.calls[2][1].method).toBe('POST');
    expect(assign).not.toHaveBeenCalled();
  });

  it('requires reauthentication on a stale owner and never retries with another session', async () => {
    const http = requests();
    const store = new Workspace();
    http.mockResolvedValueOnce(Response.json([]));
    await store.apply(signed);
    http.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(store.save(chat)).rejects.toThrow(SessionExpired);
    expect(http).toHaveBeenCalledTimes(2);
    store.reset();
    expect(store.account()).toBeNull();
    expect(store.chats()).toEqual([]);
  });

  it('passes the signed-in owner to chat without requesting a guest', async () => {
    const http = requests();
    const active = new ReplyRequest();
    http.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const challenge = vi.fn();
    await expect(active.run([{ role: 'user', content: 'test' }], () => {}, signed, challenge))
      .rejects.toThrow(SessionExpired);
    expect(http).toHaveBeenCalledTimes(1);
    expect(http.mock.calls[0][0]).toBe('/api/chat/stream');
    expect(http.mock.calls[0][1].headers).toMatchObject({ 'X-ModelPort-Account': alice.id });
    expect(challenge).not.toHaveBeenCalled();
  });
});

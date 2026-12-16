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
    expect(await new HistoryStore().copies()).toEqual([chat]);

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
    expect(await new HistoryStore().copies()).toEqual([]);

    http.mockImplementationOnce(async (_path, options) =>
      Response.json({ ...JSON.parse(String(options.body)), version: 1, updated: 11 }));
    await store.saveCopy();
    expect(store.current()?.id).not.toBe(chat.id);
    expect(store.current()?.title).toBe('My edit (copy)');
    expect(JSON.parse(String(http.mock.calls[2][1].body)).version).toBe(0);
  });

  it('copies guest chats only on request with new IDs and skips identical imports', async () => {
    const http = requests();
    const store = new Workspace();
    await new HistoryStore().save(chat);
    http.mockResolvedValueOnce(Response.json([]));
    await store.apply(signed);
    expect(http).toHaveBeenCalledTimes(1);
    http.mockImplementationOnce(async (_path, options) =>
      Response.json({ ...JSON.parse(String(options.body)), version: 1, updated: 11 }));
    expect(await store.importGuest()).toBe(1);
    expect(await store.importGuest()).toBe(0);
    expect(store.chats()[0].id).not.toBe(chat.id);
    expect(store.chats()[0].turns).toEqual(chat.turns);
    expect(await new HistoryStore().copies()).toEqual([chat]);
    expect(http).toHaveBeenCalledTimes(2);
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
    http.mockResolvedValueOnce(Response.json(signed));
    await store.settings('A', 'system');
    expect(http.mock.calls[3][0]).toBe('/api/account');
    expect(http.mock.calls[3][1].headers).toMatchObject({
      'X-CSRF-Token': 'fresh', 'X-ModelPort-Account': alice.id
    });
    expect(JSON.parse(String(http.mock.calls[3][1].body))).toEqual({ displayName: 'A', theme: 'system' });
  });

  it('offers both sign-in methods and sends only an empty object to the Access shortcut', async () => {
    TestBed.configureTestingModule({ imports: [AccountDialog], providers: [Workspace] });
    const http = requests();
    const store = TestBed.inject(Workspace);
    await store.apply({ ...guest, accessEmail: alice.email });
    const fixture = TestBed.createComponent(AccountDialog);
    await fixture.whenStable();
    const ui = fixture.nativeElement as HTMLElement;
    expect(ui.querySelector('[data-testid="access-sign-in"]')?.textContent).toContain(alice.email);
    expect(ui.querySelector('[data-testid="request-code"]')).toBeTruthy();
    http.mockResolvedValueOnce(Response.json(signed));
    await store.access();
    expect(http.mock.calls[0][0]).toBe('/api/auth/access');
    expect(http.mock.calls[0][1].body).toBe('{}');
  });

  it('redirects to Cloudflare only after confirming app sign-out', async () => {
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
    expect(ui.querySelector('[data-testid="logout-access"]')).toBeTruthy();
    http.mockResolvedValueOnce(new Response(null, { status: 503 }));
    dialog.logout(true);
    await vi.waitFor(() => expect(dialog.busy()).toBe(false));
    expect(assign).not.toHaveBeenCalled();
    http.mockResolvedValueOnce(Response.json(guest));
    dialog.logout(true);
    await vi.waitFor(() => expect(dialog.busy()).toBe(false));
    expect(http.mock.calls[2][0]).toBe('/api/auth/logout');
    expect(http.mock.calls[2][1].method).toBe('POST');
    expect(assign).toHaveBeenCalledWith('/cdn-cgi/access/logout');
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

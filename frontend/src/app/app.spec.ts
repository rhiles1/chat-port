import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app';
import { ChatError, ReplyRequest } from './stream';
import { demo, gemma } from './providers.fixture';
import { Model } from './models';
import { HistoryStore } from './history';

const bootstrapResponse = (provider = demo) => Response.json({
  ...provider, sessionActive: true, csrfToken: 'unit'
});
const model: Model = { id: 'openai/test', provider: 'openai', name: 'Test', reasoning: ['low'] };
const catalog = [model];
const secret = 'test-synthetic-secret';

describe('chat workspace', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    sessionStorage.clear();
    vi.stubGlobal('fetch', vi.fn(async () => bootstrapResponse()));
    TestBed.configureTestingModule({ imports: [App] });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('opens the technical résumé in a new tab even before a draft is started', async () => {
    const fixture = TestBed.createComponent(App);
    await vi.waitFor(() => expect(fixture.componentInstance.history.loaded()).toBe(true));
    await fixture.whenStable();
    const link = (fixture.nativeElement as HTMLElement).querySelector<HTMLAnchorElement>('a[aria-label="Tech stack"]')!;
    expect(link.getAttribute('href')).toBe('/info');
    expect(link.title).toBe('Technical résumé (PDF)');
    expect(link.type).toBe('application/pdf');
    expect(link.target).toBe('_blank');
    expect(link.relList.contains('noopener')).toBe(true);
  });

  it('checks readiness on load and explicit submit and recovers without replaying a message', async () => {
    let ready = false;
    const http = vi.fn(async () => bootstrapResponse({ ...gemma, available: ready }));
    vi.stubGlobal('fetch', http);
    const run = vi.spyOn(ReplyRequest.prototype, 'run').mockResolvedValue('length');
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    await vi.waitFor(() => expect(app.history.loaded()).toBe(true));
    await fixture.whenStable();
    const ui = fixture.nativeElement as HTMLElement;
    expect(ui.querySelector('[data-testid="provider"]')?.textContent?.trim()).toBe('Gemma 3 12B');
    expect(ui.querySelector('[data-testid="unavailable"]')).toBeTruthy();
    app.draft.set('🐱'.repeat(1751));
    expect(app.sendable()).toBe(false);
    app.draft.set('Ask locally');
    await app.submit();
    expect(app.history.current()?.turns[0].state).toBe('failed');
    ready = true;
    await app.refresh();
    await fixture.whenStable();
    expect(ui.querySelector('[data-testid="unavailable"]')).toBeNull();
    expect(run).not.toHaveBeenCalled();
    await app.submit(true);
    await fixture.whenStable();
    expect(http).toHaveBeenCalledTimes(4);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][2].model).toBe('gemma3:12b');
    expect(ui.querySelector('[data-testid="length"]')).toBeTruthy();
  });

  it('starts empty, disables blank messages and respects Shift+Enter and offline state', async () => {
    const fixture = TestBed.createComponent(App);
    await vi.waitFor(() => expect(fixture.componentInstance.history.loaded()).toBe(true));
    await fixture.whenStable();
    const ui = fixture.nativeElement as HTMLElement;
    const send = ui.querySelector<HTMLButtonElement>('[data-testid="send"]')!;
    const input = ui.querySelector('textarea')!;
    expect(ui.querySelector('h1')?.textContent).toBe('How can I help you?');
    expect(input.placeholder).toBe('Ask anything');
    expect(ui.querySelector('[data-testid="model-status"]')?.textContent).toBe('Demo');
    expect(ui.textContent).not.toMatch(/fixed response|on this device|guest chats/i);
    expect(send.disabled).toBe(true);
    input.value = 'text';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }));
    await fixture.whenStable();
    expect(send.disabled).toBe(false);
    window.dispatchEvent(new Event('offline'));
    await fixture.whenStable();
    expect(ui.textContent).toContain('You’re offline');
    expect(send.disabled).toBe(true);
  });

  it('shows a request failure and waits for explicit retry with a new ID, rendering literal text', async () => {
    const run = vi.spyOn(ReplyRequest.prototype, 'run')
      .mockRejectedValueOnce(new ChatError('Server offline'))
      .mockImplementationOnce(async (_, delta) => { delta('<script>value</script>'); return 'complete'; });
    const fixture = TestBed.createComponent(App);
    await vi.waitFor(() => expect(fixture.componentInstance.history.loaded()).toBe(true));
    await fixture.whenStable();
    const app = fixture.componentInstance;
    const ui = fixture.nativeElement as HTMLElement;
    app.draft.set('<img src=x>');
    await app.submit();
    await fixture.whenStable();
    expect(run).toHaveBeenCalledTimes(1);
    expect(ui.querySelector('[data-testid="error"]')?.textContent).toContain('Server offline');
    expect(ui.querySelector('[data-testid="user-message"]')?.textContent).toBe('<img src=x>');
    expect(ui.querySelector('img[src=x]')).toBeNull();
    await app.submit(true);
    await fixture.whenStable();
    expect(run).toHaveBeenCalledTimes(2);
    const [first, second] = run.mock.contexts as ReplyRequest[];
    expect(first.id).not.toBe(second.id);
    expect(ui.querySelector('[data-testid="error"]')).toBeNull();
    expect(ui.querySelectorAll('[data-testid="user-message"]')).toHaveLength(1);
    expect(ui.querySelector('[data-testid="assistant-message"]')?.textContent).toBe('<script>value</script>');
    expect(ui.querySelector('script')).toBeNull();
  });

  it('wipes entered and active keys across account, sign-out and page changes', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    await vi.waitFor(() => expect(app.history.loaded()).toBe(true));
    const ui = fixture.nativeElement as HTMLElement;
    const key = ui.querySelector<HTMLInputElement>('[data-testid="key-input"]')!;
    const guest = { ...demo, catalog, csrfToken: 'unit', sessionActive: true };
    const signed = { ...guest, account: {
      id: 'signed-in', displayName: '', email: 'test@example.test', theme: 'light' as const
    } };
    app.models.update(catalog);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
    for (const session of [signed, guest]) {
      app.models.use('openai', secret);
      key.value = secret;
      await app.sessionChanged(session);
      expect(app.models.connected().size).toBe(0);
      expect(app.models.selected()).toBeNull();
      expect(key.value).toBe('');
    }
    app.models.use('openai', secret);
    window.dispatchEvent(new Event('pagehide'));
    expect(app.models.connected().size).toBe(0);
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(secret);
  });

  it('blocks keys in drafts before creating a chat and does not expose them when changing providers', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    await vi.waitFor(() => expect(app.history.loaded()).toBe(true));
    app.models.update(catalog);
    const ui = fixture.nativeElement as HTMLElement;
    const key = ui.querySelector<HTMLInputElement>('[data-testid="key-input"]')!;
    expect(key.type).toBe('password');
    expect(key.autocomplete).toBe('off');
    expect(key.disabled).toBe(true);
    const modal = key.closest('dialog')!;
    modal.showModal = () => { modal.open = true; };
    modal.close = () => { modal.open = false; };
    app.modelDialog().manage();
    expect(key.disabled).toBe(false);
    key.value = secret;
    app.modelDialog().changeTab('google');
    expect(key.value).toBe('');
    app.modelDialog().changeTab('openai');
    key.value = secret;
    app.modelDialog().add();
    expect(key.disabled).toBe(true);
    expect(key.value).toBe('');
    expect(app.models.live()).toBe(true);
    const draft = ui.querySelector('textarea')!;
    draft.value = secret;
    draft.dispatchEvent(new Event('input'));
    expect(draft.value).toBe('');
    app.draft.set('Key ' + secret);
    await app.submit();
    expect(app.history.chats()).toHaveLength(0);
    const persisted = new HistoryStore();
    await persisted.load();
    expect(persisted.chats()).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('starts fresh on provider change, keeps a draft and asks before sharing an older chat', async () => {
    const response = { ...demo, catalog, csrfToken: 'unit', sessionActive: true };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(response)));
    const run = vi.spyOn(ReplyRequest.prototype, 'run').mockImplementation(async (_, delta) => {
      delta('reply');
      return 'complete';
    });
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    await vi.waitFor(() => expect(app.history.loaded()).toBe(true));
    const consent = vi.spyOn(app.modelDialog(), 'askToResume').mockImplementation(() => {});
    app.draft.set('earlier');
    await app.submit();
    const older = app.history.current()!;
    app.draft.set('draft');
    app.models.use('openai', secret);
    app.destinationChanged();
    expect(app.history.current()).toBeUndefined();
    expect(app.draft()).toBe('draft');
    await app.submit();
    expect(run.mock.calls[1][0]).toHaveLength(1);
    const active = app.history.current()!;
    app.open(older.id);
    app.draft.set('share?');
    await app.submit();
    expect(consent).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledTimes(2);
    await app.submit(false, true);
    expect(run.mock.calls[2][0][0].content).toBe('earlier');
    app.open(active.id);
    app.draft.set('next');
    await app.submit();
    expect(consent).toHaveBeenCalledOnce();
    expect(run.mock.calls[3][0][0].content).toBe('draft');
  });

  it('preserves a stopped partial reply and prevents concurrent sends', async () => {
    const run = vi.spyOn(ReplyRequest.prototype, 'run').mockImplementation(function (this: ReplyRequest, _, delta) {
      delta('partial');
      return new Promise(resolve => this.abort.signal.addEventListener('abort', () => resolve('stopped')));
    });
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    await vi.waitFor(() => expect(app.history.loaded()).toBe(true));
    await fixture.whenStable();
    app.draft.set('question');
    const draft = app.submit();
    await app.submit(true);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[data-testid="stop"]')).toBeTruthy();
    await app.stop();
    await draft;
    await fixture.whenStable();
    expect(run).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.querySelector('[data-testid="stopped"]')).toBeTruthy();
    expect(app.history.current()?.turns[0].reply).toBe('partial');
  });
});

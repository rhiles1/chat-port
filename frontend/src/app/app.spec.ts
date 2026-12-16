import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app';
import { ChatError, ReplyRequest } from './stream';
import { demo, gemma } from './providers.fixture';

const bootstrapResponse = (provider = demo) => Response.json({
  ...provider, sessionActive: true, csrfToken: 'unit'
});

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
    expect(ui.textContent).not.toMatch(/demo|fixed response|on this device|guest chats/i);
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

import 'fake-indexeddb/auto';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app';
import { HistoryStore } from './history';
import { ChatError, ReplyRequest } from './stream';

describe('chat workspace', () => {
  beforeEach(async () => {
    TestBed.configureTestingModule({ imports: [App] });
    await TestBed.inject(HistoryStore).remove();
  });
  afterEach(() => vi.restoreAllMocks());

  it('starts empty, disables blank messages and respects Shift+Enter and offline state', async () => {
    const fixture = TestBed.createComponent(App);
    await vi.waitFor(() => expect(fixture.componentInstance.history.loaded()).toBe(true));
    await fixture.whenStable();
    const ui = fixture.nativeElement as HTMLElement;
    const send = ui.querySelector<HTMLButtonElement>('[data-testid="send"]')!;
    const input = ui.querySelector('textarea')!;
    expect(ui.textContent).toContain('Demo · Fixed response');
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

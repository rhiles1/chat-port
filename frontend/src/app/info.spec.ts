import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Info } from './info';
import { demo, gemma } from './providers.fixture';
import { isHosted } from './stream';

describe('engineering overview', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [Info], providers: [provideRouter([])] });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('recognizes loopback addresses and does not require a specific hosted domain', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) expect(isHosted(host)).toBe(false);
    expect(isHosted('chat.example')).toBe(true);
  });

  it('separates a hosted fixed reply from historical GPU results', async () => {
    vi.stubGlobal('location', new URL('https://chat.example/info'));
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...demo, googleEnabled: true })));
    const fixture = TestBed.createComponent(Info);
    await vi.waitFor(() => expect(fixture.componentInstance.ready()).toBe(true));
    await fixture.whenStable();
    const ui = fixture.nativeElement as HTMLElement;
    expect(ui.querySelector('[role="status"]')?.textContent).toBe('Demo ready');
    expect(ui.querySelector('.hero')?.textContent).toContain('hosted demo streams a fixed reply');
    expect(ui.querySelector('.hero')?.textContent).toContain('open to guests');
    expect(ui.querySelector('[data-testid="info-privacy"]')?.getAttribute('href')).toBe('/privacy');
    expect(ui.textContent).toContain('Spring Security verifies Google sign-in with OpenID Connect');
    expect(ui.querySelector('.architecture')?.textContent).toContain('Java demo');
    expect(ui.querySelector('.architecture')?.textContent).not.toMatch(/GPU|Ollama|Gemma|loopback/);
    expect(ui.querySelector('.evidence')?.textContent).toContain('Historical results');
    expect(ui.querySelector('.evidence')?.textContent).toContain('Local Gemma 3 12B benchmark');
    expect(ui.querySelector('.evidence')?.textContent).toContain('GPU memory during test');
  });

  it('shows local inference for a Gemma deployment', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(gemma)));
    const fixture = TestBed.createComponent(Info);
    await vi.waitFor(() => expect(fixture.componentInstance.ready()).toBe(true));
    await fixture.whenStable();
    const ui = fixture.nativeElement as HTMLElement;
    expect(ui.querySelector('.hero')?.textContent).toContain('runs locally in Ollama');
    expect(ui.querySelector('.architecture')?.textContent).toContain('8,192-token context');
    expect(ui.querySelector('.architecture')?.textContent).not.toContain('Java demo');
  });

  it('does not assume a model when the readiness check fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline')));
    const fixture = TestBed.createComponent(Info);
    await vi.waitFor(() => expect(fixture.componentInstance.status()).toContain('unavailable'));
    await fixture.whenStable();
    const ui = fixture.nativeElement as HTMLElement;
    expect(ui.querySelector('[role="status"]')?.textContent).toBe('Provider status unavailable');
    expect(ui.querySelector('.hero')?.textContent).not.toMatch(/Gemma|GPU|demo/);
    expect(ui.querySelector('.architecture')?.textContent).not.toMatch(/Gemma|Ollama|Java demo/);
  });
});

import { TestBed } from '@angular/core/testing';
import { provideRouter, RouterLink } from '@angular/router';
import { By } from '@angular/platform-browser';
import { expect, it } from 'vitest';
import { Privacy } from './privacy';

it('keeps chat navigation in the app and opens the technical résumé as a native PDF link', async () => {
  TestBed.configureTestingModule({ imports: [Privacy], providers: [provideRouter([])] });
  const fixture = TestBed.createComponent(Privacy);
  await fixture.whenStable();
  const ui = fixture.nativeElement as HTMLElement;
  expect(ui.querySelector('h1')?.textContent).toBe('Privacy notice');
  expect(ui.textContent).toContain('Using your own API key');
  expect(ui.textContent).toContain('Cloudflare and the ModelPort server');
  expect(ui.textContent).toContain('only in this tab’s memory');
  expect(ui.querySelector('nav a.open')?.getAttribute('href')).toBe('/');
  const pdf = fixture.debugElement.query(By.css('a[href="/info"]'));
  const link = pdf.nativeElement as HTMLAnchorElement;
  expect(pdf.providerTokens).not.toContain(RouterLink);
  expect(link.textContent?.trim()).toBe('Technical résumé (PDF)');
  expect(link.type).toBe('application/pdf');
  expect(link.target).toBe('_blank');
  expect(link.relList.contains('noopener')).toBe(true);
});

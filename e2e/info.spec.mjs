import { expect, test } from '@playwright/test';

test('the overview works as a direct URL and a round trip from chat', async ({page}) => {
  const requests = [];
  page.on('request', r => { if (r.method() === 'POST') requests.push(r.url()); });
  await page.goto('/');
  await page.getByRole('link', {name:'Tech stack'}).click();
  await expect(page).toHaveURL(/\/info$/);
  await page.reload();
  await expect(page.getByRole('heading', {name:'Inside ModelPort'})).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Demo ready');
  for (const [name, detail] of [
    ['Angular 22','IndexedDB'], ['Nginx','buffering'], ['Spring Boot','CSRF'], ['Java demo','Server-Sent Events']
  ]) {
    const button = page.getByRole('button', {name:new RegExp(name)});
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('#layer-detail .selected')).toContainText(detail);
  }
  await page.emulateMedia({media:'print'});
  await expect(page.locator('#layer-detail h3:visible')).toHaveCount(4);
  await page.emulateMedia({media:'screen'});
  await page.setViewportSize({width:320,height:640});
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole('link',{name:'Open chat'}).click();
  await expect(page.getByTestId('composer')).toBeVisible();
  expect(requests).toEqual([]);
});

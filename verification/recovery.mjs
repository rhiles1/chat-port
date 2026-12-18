// Coordinate actual service interruptions with verify.ps1, keeping the tab open.
import { access, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';

async function interrupt(service, stage) {
  await writeFile('/results/' + service + '.requested', '');
  for (let i = 0; i < 600; i++) {
    try {
      await access('/results/' + service + '.' + stage);
      return;
    } catch {
      await delay(250);
    }
  }
  throw new Error('Timed out waiting for ' + service);
}

const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const submitted = [];
  const get = name => page.getByTestId(name);
  page.on('response', res => {
    const path = new URL(res.url()).pathname;
    if (path.startsWith('/api/')) console.log(path, res.status());
  });
  page.on('pageerror', error => console.log(error.name, error.message));
  page.on('request', request => {
    if (request.url().endsWith('/api/chat/stream')) submitted.push(request.headers()['idempotency-key']);
  });
  await page.goto('http://localhost:8080/');
  const send = async text => {
    await get('composer').fill(text);
    await get('send').click();
  };
  const checkReply = async count => {
    await expect(get('assistant-message').nth(count - 1)).toHaveText(/^Lorem ipsum\b[\s\S]+\.$/, {timeout:12000});
    await expect(get('stop')).toHaveCount(0);
    expect(submitted).toHaveLength(count);
  };
  await send('MP-Recovery-724 before');
  await checkReply(1);
  await interrupt('redis', 'ready');
  await send('MP-Recovery-724 after');
  await checkReply(2);
  await expect(get('user-message').first()).toContainText('MP-Recovery-724 before');
  await interrupt('api', 'stopped');
  const outage = page.waitForResponse('**/api/bootstrap');
  await send('MP-Recovery-724 unavailable');
  expect((await outage).status()).toBe(503);
  await expect(get('error').last()).toBeVisible({timeout:12000});
  await interrupt('restore', 'ready');
  await delay(2200);
  expect(submitted).toHaveLength(2);
  await send('MP-Recovery-724 restored');
  await checkReply(3);
  await page.reload();
  await expect(get('user-message').first()).toContainText('MP-Recovery-724 before');
  await expect(get('user-message').last()).toContainText('MP-Recovery-724 restored');
  await writeFile('/results/recovery.json', JSON.stringify({completed:submitted, canceled:[]}));
  console.log('Redis loss, API outage, no automatic replay, explicit recovery and reload passed');
} finally {
  await browser.close();
}

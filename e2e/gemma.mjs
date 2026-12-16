// Run with "node gemma.mjs" in the browser image on web's network.
// Uses a fresh browser profile, real requests, and only synthetic conversations.
import { chromium, expect } from '@playwright/test';
import { writeFile, access, mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const results = process.env.RESULTS_DIR ?? 'test-results';
const url = process.env.MODELPORT_URL ?? 'http://localhost:8080';
const interruptions = process.argv.includes('--outage');
await mkdir(results, { recursive: true });
const browser = await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL});
const page = await browser.newPage({ viewport: {width: 1360, height: 850}, colorScheme: 'light' });
const ui = name => page.getByTestId(name);
const streams = [];
const records = [];
const external = [];
page.on('request', req => {
  if (req.url().endsWith('/api/chat/stream')) streams.push(req.headers()['idempotency-key']);
  if (/^https?:/.test(req.url()) && new URL(req.url()).origin !== url) external.push(new URL(req.url()).host);
});

async function send(prompt, expected, cancel = false) {
  const index = await ui('assistant-message').count();
  const count = streams.length;
  await ui('composer').fill(prompt);
  await page.evaluate(index => {
    window.observed = [];
    window.watcher = new MutationObserver(() => {
      const text = document.querySelectorAll('[data-testid="assistant-message"]')[index]?.textContent ?? '';
      if (text.length > (window.observed.at(-1)?.chars ?? 0)) {
        window.observed.push({ chars: text.length, time: Date.now() });
      }
    });
    window.watcher.observe(document.body, {subtree:true, characterData:true, childList:true});
  }, index);
  const pending = page.waitForResponse('**/api/chat/stream');
  const start = Date.now();
  await ui('send').click();
  const res = await pending;
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('text/event-stream');
  const body = res.request().postDataJSON();
  expect(body.model).toBe('gemma3:12b');
  expect(body.messages.at(-1)).toEqual({role:'user', content:prompt});
  const id = res.request().headers()['idempotency-key'];
  const reply = ui('assistant-message').nth(index);
  await reply.waitFor({ timeout:120000 });
  if (cancel) {
    const ack = page.waitForResponse('**/api/chat/' + id + '/cancel');
    await ui('stop').click();
    expect((await ack).status()).toBe(204);
    await expect(ui('stopped').last()).toBeVisible();
  }
  await expect(ui('stop')).toHaveCount(0, {timeout:125000});
  const done = Date.now();
  await expect(ui('error')).toHaveCount(0);
  if (cancel) {
    const partial = await reply.textContent();
    await delay(900);
    expect(await reply.textContent()).toBe(partial);
  }
  const deltas = await page.evaluate(() => {
    window.watcher.disconnect();
    return window.observed;
  });
  const text = (await reply.textContent()).trim();
  expect(text).not.toBe('Hello, world!');
  expect(text.length).toBeGreaterThan(0);
  if (!cancel) expect(text).toMatch(expected);
  expect(streams).toHaveLength(count + 1);
  const item = { id, state:cancel ? 'canceled':'completed', firstMs:deltas[0].time - start,
    elapsedMs:done-start, updates:deltas.length, deltaSpanMs:deltas.at(-1).time-deltas[0].time };
  console.log(JSON.stringify(item));
  records.push(item);
  return {text, item, body};
}

async function signal(action) {
  await writeFile(results + '/' + action + '.requested', '');
  for (let i = 0; i < 480; i++) {
    try { await access(results + '/' + action + '.ready'); return; }
    catch { await delay(250); }
  }
  throw new Error('Timed out waiting for ' + action);
}

try {
  await page.goto(url + '/');
  await expect(ui('provider')).toContainText('Gemma 3 12B · Local');
  const a = await send('My project codename is Juniper-482. Confirm by repeating the codename, then describe a juniper tree in two sentences.', /juniper[- ]?482/i);
  expect(a.item.updates).toBeGreaterThan(1);
  expect(a.item.deltaSpanMs).toBeGreaterThan(0);
  const b = await send('What is the capital of Japan? Answer in one word.', /Tokyo/i);
  expect(a.text).not.toEqual(b.text);
  const c = await send('What was my project codename? Reply only with that codename.', /juniper[- ]?482/i);
  expect(c.body.messages.map(m => m.role)).toEqual(['user','assistant','user','assistant','user']);
  console.log('Generated answers:', JSON.stringify([a.text,b.text,c.text]));
  await page.reload();
  await expect(ui('assistant-message')).toHaveCount(3);
  await expect(ui('provider')).toContainText('Gemma 3 12B · Local');
  expect((await ui('assistant-message').last().textContent()).trim()).toBe(c.text);
  await page.screenshot({path:results + '/gemma.png'});
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(ui('composer')).toBeInViewport();
  await page.screenshot({path:results + '/gemma-mobile.png'});
  await page.setViewportSize({width:1360,height:850});
  await send('Write a detailed numbered list of 100 tips for growing herbs in a garden.', null, true);
  if (interruptions) {
    await signal('stop');
    const offline = await page.request.get(url + '/api/bootstrap');
    const info = await offline.json();
    expect(info.model).toBe('gemma3:12b');
    expect(info.available).toBe(false);
    await page.reload();
    await expect(ui('unavailable')).toBeVisible({timeout:15000});
    await signal('start');
    await delay(1200);
    expect(streams).toHaveLength(4);
    const refresh = page.waitForResponse('**/api/bootstrap');
    await ui('refresh-provider').click();
    const refreshed = await refresh;
    expect((await refreshed.json()).available).toBe(true);
    await expect(ui('provider')).toContainText('Gemma 3 12B · Local');
    await expect(ui('unavailable')).toBeHidden();
    await expect(ui('assistant-message')).toHaveCount(4);
  }
  await send('What is six times seven? Give only the number.', /42/);
  expect(external).toEqual([]);
  expect(streams).toHaveLength(5);
  await writeFile(results + '/gemma.json', JSON.stringify(records, null, 2));
} catch (error) {
  await page.screenshot({path:results + '/gemma-failure.png'});
  throw error;
} finally {
  await browser.close();
}

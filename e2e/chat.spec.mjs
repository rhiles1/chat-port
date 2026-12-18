import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const results = process.env.RESULTS_DIR ?? 'test-results';
const requests = { completed: [], canceled: [], timings: [] };
const demoReply = /^Lorem ipsum\b.+\.$/;
const probe = 'MP-Browser-Pine-741';
const id = (page, name) => page.getByTestId(name);
const replies = page => id(page, 'assistant-message');
const isStream = response => new URL(response.url()).pathname === '/api/chat/stream';

test.beforeAll(() => mkdir(results, { recursive: true }));
test.afterAll(() => writeFile(results + '/requests.json', JSON.stringify(requests, null, 2)));

test.beforeEach(async ({ page }) => {
  const bootstrap = page.waitForResponse('**/api/bootstrap');
  await page.goto('/');
  const { model, available } = await (await bootstrap).json();
  expect(model).toBe('demo');
  expect(available).toBe(true);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('How can I help you?');
  await expect(id(page, 'composer')).toBeVisible();
  await expect(id(page, 'composer')).toHaveAttribute('placeholder', 'Ask anything');
  await expect(id(page, 'model-status')).toHaveText('Demo');
  await expect(page.locator('main')).not.toContainText(/fixed response|enter to send/i);
});

// Capture actual changes to the displayed answer without wrapping fetch or
// changing the response. A buffered stream would skip the intermediate states.
async function start(page, text, action = 'send') {
  if (action !== 'retry') await id(page, 'composer').fill(text);
  const index = await id(page, 'user-message').count() - Number(action === 'retry');
  await page.evaluate(index => {
    window.deltas = [];
    window.streamStarted = Date.now();
    window.observer = new MutationObserver(() => {
      const messages = document.querySelectorAll('[data-testid="assistant-message"]');
      const value = messages[index]?.textContent.trim();
      if (value?.startsWith('Lorem') && window.deltas.at(-1)?.value !== value) {
        window.deltas.push({ value, at: Date.now() });
      }
    });
    window.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }, index);
  const incoming = page.waitForResponse(isStream);
  if (action === 'enter') await id(page, 'composer').press('Enter');
  else await id(page, action).last().click();
  const response = await incoming;
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('text/event-stream');
  expect(response.headers()['content-encoding']).toBeUndefined();
  const request = response.request();
  expect(request.method()).toBe('POST');
  expect(Boolean(request.headers()['x-csrf-token'])).toBe(true);
  expect(request.headers()['x-modelport-key'] === undefined).toBe(true);
  expect(request.postDataJSON().model).toBe('demo');
  expect(request.postDataJSON().messages.at(-1)).toEqual({ role: 'user', content: text });
  const requestId = request.headers()['idempotency-key'];
  expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
  // The observer records the first delta even if the next one arrives before polling.
  await page.waitForFunction(() => window.deltas.length > 0, undefined, { timeout: 5000 });
  expect(await page.evaluate(() => window.deltas[0].value)).toBe('Lorem');
  await expect(id(page, 'stop')).toBeVisible();
  return requestId;
}

async function complete(page, text, action) {
  const requestId = await start(page, text, action);
  await expect(id(page, 'stop')).toBeHidden();
  await expect(replies(page).last()).toHaveText(demoReply);
  const { changes, started } = await page.evaluate(() => {
    window.observer.disconnect();
    return { changes: window.deltas, started: window.streamStarted };
  });
  expect(changes.length).toBeGreaterThanOrEqual(7);
  for (let i = 1; i < changes.length; i++) {
    expect(changes[i].value.startsWith(changes[i - 1].value)).toBe(true);
  }
  const first = changes[0].at;
  const last = changes.at(-1).at;
  expect(last - started).toBeGreaterThan(1700);
  expect(last - first).toBeGreaterThan(1200);
  const trace = { requestId, first, last, deltas: changes.length };
  requests.timings.push(trace);
  requests.completed.push(requestId);
  console.log('Rendered deltas (epoch ms)', JSON.stringify(trace));
  return changes.at(-1).value;
}

async function snapshot(page, name) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(id(page, 'composer')).toBeInViewport();
  await page.screenshot({ path: results + '/' + name + '.png', animations: 'disabled' });
}

async function menu(page, action) {
  await id(page, 'chat-actions').click();
  await id(page, action).click();
}

async function exported(page, format) {
  const pending = page.waitForEvent('download');
  await menu(page, 'export-' + format);
  const file = await pending;
  expect(file.suggestedFilename()).toMatch(new RegExp('[.]' + format + '$'));
  const content = await readFile(await file.path(), 'utf8');
  expect(content).not.toMatch(/MP_CSRF|MP_SESSION|csrfToken|idempotency-key/i);
  return content;
}

test('two streamed demo replies, copy, local history, search, exports and deletion', async ({ page }) => {
  const second = 'Literal <em>text</em> and 🌲';
  const title = 'Forest notebook';
  const streams = [];
  page.on('request', request => {
    if (isStream(request)) streams.push(request.postDataJSON());
  });
  await snapshot(page, 'desktop-empty');
  const firstReply = await complete(page, probe, 'enter');
  await expect(id(page, 'conversation')).toContainText(probe);
  const secondReply = await complete(page, second);
  const answers = [firstReply, secondReply];
  await expect(id(page, 'user-message')).toHaveText([probe, second]);
  expect(streams[1]).toEqual({ model: 'demo', messages: [
    { role: 'user', content: probe },
    { role: 'assistant', content: firstReply },
    { role: 'user', content: second },
  ] });
  await expect(replies(page)).toHaveText(answers);
  await snapshot(page, 'desktop-chat');
  await id(page, 'copy').last().click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(secondReply);
  await id(page, 'theme').click();
  await snapshot(page, 'desktop-dark');
  await page.reload();
  await expect(replies(page)).toHaveText(answers);
  await id(page, 'new-chat').click();
  await expect(replies(page)).toHaveCount(0);
  await id(page, 'conversation').click();
  await expect(replies(page)).toHaveText(answers);

  await menu(page, 'rename');
  await id(page, 'rename-input').fill(title);
  await id(page, 'confirm').click();
  await expect(id(page, 'conversation')).toContainText(title);
  await id(page, 'search').fill('unrelated');
  await expect(id(page, 'conversation')).toHaveCount(0);
  await id(page, 'search').fill('FOREST');
  await expect(id(page, 'conversation')).toHaveCount(1);
  await id(page, 'search').fill('');

  const json = JSON.parse(await exported(page, 'json'));
  expect(json).toEqual({ title, turns: [probe, second].map((user, index) => ({
    user, reply: answers[index], state: 'complete',
  })) });
  const markdown = await exported(page, 'md');
  for (const item of [title, probe, second, ...answers]) expect(markdown).toContain(item);
  await menu(page, 'delete');
  await id(page, 'confirm').click();
  await expect(id(page, 'conversation')).toHaveCount(0);
  await page.reload();
  await expect(id(page, 'composer')).toBeVisible();
  await expect(id(page, 'conversation')).toHaveCount(0);
  expect(streams).toHaveLength(2);
});

test('stop after the first chunk and send again', async ({ page }) => {
  const requestId = await start(page, probe + ' stop');
  const cancel = page.waitForResponse('**/api/chat/' + requestId + '/cancel');
  await id(page, 'stop').click();
  expect((await cancel).status()).toBe(204);
  requests.canceled.push(requestId);
  await page.evaluate(() => window.observer.disconnect());
  await expect(id(page, 'stopped')).toBeVisible();
  const partial = await replies(page).textContent();
  expect(partial).toMatch(/^Lorem\b/);
  const answer = await complete(page, probe + ' following stop');
  await expect(replies(page)).toHaveText([partial, answer]);
});

test('a reload preserves the interrupted reply until a manual retry', async ({ page }) => {
  const text = probe + ' reload';
  const streams = [];
  page.on('request', request => {
    if (isStream(request)) streams.push(request.headers()['idempotency-key']);
  });
  const requestId = await start(page, text);
  requests.canceled.push(requestId);
  await page.reload();
  await expect(id(page, 'interrupted')).toBeVisible();
  await expect(replies(page)).toHaveText([/^Lorem\b/]);
  expect(streams).toEqual([requestId]);
  const answer = await complete(page, text, 'retry');
  expect(streams).toHaveLength(2);
  expect(streams[1]).not.toBe(requestId);
  await expect(replies(page)).toHaveText([answer]);
});

test.describe('mobile', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('send, reopen using the drawer and clear device history', async ({ page }) => {
    await snapshot(page, 'mobile-empty');
    const answer = await complete(page, probe + ' mobile');
    await snapshot(page, 'mobile-chat');
    await id(page, 'sidebar-toggle').click();
    await expect(id(page, 'conversation')).toBeVisible();
    await page.screenshot({ path: results + '/mobile-drawer.png', animations: 'disabled' });
    await id(page, 'new-chat').click();
    await expect(replies(page)).toHaveCount(0);
    await id(page, 'sidebar-toggle').click();
    await id(page, 'conversation').click();
    await expect(replies(page)).toHaveText([answer]);
    await id(page, 'sidebar-toggle').click();
    await id(page, 'clear-history').click();
    await id(page, 'confirm').click();
    await expect(replies(page)).toHaveCount(0);
    await page.reload();
    await id(page, 'sidebar-toggle').click();
    await expect(id(page, 'conversation')).toHaveCount(0);
  });
});

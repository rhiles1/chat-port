import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';

const marker = 'mp-synthetic-';
const providers = ['openai', 'anthropic', 'google'];
const ui = (page, id) => page.getByTestId(id);
const event = (name, data) => 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n';

// Keep the real local catalog, sessions and persistence. Never let a stream,
// external request or credential reach a network service in these tests.
export async function providerWorkspace(page, baseURL) {
  const origin = new URL(baseURL);
  expect(['localhost', '127.0.0.1']).toContain(origin.hostname);
  const attempts = [];
  const keys = new Map();
  const violations = new Set();
  const context = page.context();
  const scenario = { failure: null };
  const checkLog = text => {
    if (text.includes(marker)) violations.add('console');
  };
  page.on('console', msg => checkLog(msg.text()));
  page.on('pageerror', error => checkLog(error.message));
  await context.routeWebSocket(/.*/, socket => {
    violations.add('unexpected socket');
    socket.close();
  });
  await context.route('**/*', async route => {
    const request = route.request();
    const target = new URL(request.url());
    const stream = target.pathname === '/api/chat/stream';
    const { 'x-modelport-key': key, ...headers } = await request.allHeaders();
    const body = request.postData() ?? '';
    if (target.origin !== origin.origin || headers.authorization || (!stream && key !== undefined) ||
        [target.href, body, JSON.stringify(headers)].some(text => text.includes(marker))) {
      violations.add('external or unsafe request');
      return route.abort();
    }
    if (!stream) return route.continue();

    const { model, messages, reasoning } = JSON.parse(body);
    const requestId = headers['idempotency-key'];
    const provider = [...keys].find(([, value]) => value === key)?.[0];
    attempts.push({
      method: request.method(), model, messages, reasoning,
      keyFor: key === undefined ? null : provider ?? 'unknown',
      signedIn: !!headers['x-modelport-account'], csrf: !!headers['x-csrf-token'],
    });
    let data = event('start', { model, requestId });
    if (scenario.failure) {
      data += event('error', { code: scenario.failure, detail: 'Untrusted provider diagnostic' });
    } else {
      data += event('delta', { text: 'Offline reply ' + attempts.length }) + event('done', { reason: 'stop' });
    }
    return route.fulfill({ contentType: 'text/event-stream', body: data });
  });

  const bootstrap = page.waitForResponse('**/api/bootstrap');
  await page.goto('/');
  const { catalog } = await (await bootstrap).json();
  const models = providers.map(provider => {
    const options = catalog.filter(model => model.provider === provider);
    expect(options.length, provider + ' catalog').toBeGreaterThan(0);
    return options.find(model => model.reasoning.some(v => v && v !== 'default')) ?? options[0];
  });
  expect(models.some(m => m.reasoning.some(v => v && v !== 'default'))).toBe(true);
  await expect(ui(page, 'model-status')).toHaveText('Demo');
  return { page, models, keys, attempts, violations, scenario };
}

export async function selectModel({ page }, model) {
  await ui(page, 'model-picker').click();
  await ui(page, 'provider-' + model.provider).click();
  await ui(page, 'model-search').fill(model.name);
  await page.locator('[data-testid="model-option"][data-model="' + model.id + '"]').click();
  await expect(ui(page, 'model-picker')).toContainText(model.name);
}

export async function addKey({ page, keys }, provider) {
  await ui(page, 'key-manager').click();
  await ui(page, 'key-' + provider).click();
  const input = ui(page, 'key-input');
  await expect(input).toHaveAttribute('type', 'password');
  expect((await input.inputValue()).length).toBe(0);
  const value = marker + provider + '-' + randomUUID();
  keys.set(provider, value);
  await input.fill(value);
  await ui(page, 'key-save').click();
  await expect(input).toBeHidden();
  await expect(ui(page, 'model-status')).toHaveText('Live');
}

export async function sendFixture({ page, attempts, scenario }, model, signedIn = false) {
  const before = attempts.length;
  const prompt = 'Offline question ' + (before + 1);
  const reasoning = model?.reasoning.find(v => v && v !== 'default');
  if (reasoning) await ui(page, 'reasoning').selectOption(reasoning);
  await ui(page, 'composer').fill(prompt);
  await ui(page, 'send').click();
  if (scenario.failure) await expect(ui(page, 'error')).toBeVisible();
  else await expect(ui(page, 'assistant-message').last()).toHaveText('Offline reply ' + (before + 1));
  await expect(ui(page, 'stop')).toBeHidden();
  await expect(ui(page, 'sync-error')).toHaveCount(0);
  expect(attempts).toHaveLength(before + 1);
  expect(attempts[before]).toEqual({
    method: 'POST', model: model?.id ?? 'demo', reasoning, keyFor: model?.provider ?? null,
    messages: [{ role: 'user', content: prompt }], signedIn, csrf: true,
  });
}

export async function checkPrivacy({ page, violations }) {
  const state = await page.context().storageState({ indexedDB: true });
  expect(JSON.stringify(state).includes(marker), 'cookies, IndexedDB or local storage').toBe(false);
  const leaked = await page.evaluate(marker =>
    JSON.stringify([sessionStorage, history.state, window.name, document.body.innerText]).includes(marker), marker);
  expect(leaked, 'session storage, browser history or displayed text').toBe(false);
  expect([...violations]).toEqual([]);
}

export async function exerciseProviders(workspace, signedIn = false) {
  const { page, models } = workspace;
  for (const model of models) {
    await selectModel(workspace, model);
    await expect(ui(page, 'model-status')).toHaveText('Demo');
    await addKey(workspace, model.provider);
    await sendFixture(workspace, model, signedIn);
    await checkPrivacy(workspace);
  }
  for (const format of ['json', 'md']) {
    await ui(page, 'chat-actions').click();
    const download = page.waitForEvent('download');
    await ui(page, 'export-' + format).click();
    const file = await download;
    const content = await readFile(await file.path(), 'utf8');
    expect(content.includes(marker) || /X-ModelPort-Key|Authorization:/i.test(content)).toBe(false);
    expect(content.includes('Offline reply 3')).toBe(true);
    await file.delete();
  }
}

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from '@playwright/test';
import { addKey, checkPrivacy, exerciseProviders, providerWorkspace, selectModel } from './provider-fixture.mjs';

const inbox = process.env.MODELPORT_MAILPIT;
const ui = (page, name) => page.getByTestId(name);
const chats = page => ui(page, 'conversation');
const reply = /^Lorem ipsum\b.+\.$/;

// Keep temporary sign-in codes out of Playwright artifacts.
test.use({ screenshot: 'off', trace: 'off', video: 'off', serviceWorkers: 'block' });
test.skip(inbox === undefined, 'Requires the disposable compose.mailpit.yaml overlay');

async function mail(path) {
  const response = await fetch(new URL('/api/v1/' + path, inbox), {
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Mailpit returned HTTP ' + response.status);
  return response.json();
}

async function messageIds(email) {
  const results = await mail('search?query=' + encodeURIComponent('to:' + email));
  return results.messages
    .filter(message => message.To.some(recipient => recipient.Address === email))
    .map(message => message.ID);
}

async function signIn(page, email) {
  const previous = new Set(await messageIds(email));
  await expect(ui(page, 'sign-in')).toHaveText('Sign in');
  await ui(page, 'sign-in').click();
  await ui(page, 'email').fill(email);
  const [requested] = await Promise.all([
    page.waitForResponse('**/api/auth/request'),
    ui(page, 'request-code').click(),
  ]);
  expect(requested.status()).toBe(202);
  let id;
  await expect.poll(async () => {
    id = (await messageIds(email)).find(value => !previous.has(value));
    return Boolean(id);
  }, { timeout: 12_000, message: 'Expected a new message addressed to this account' }).toBe(true);
  const message = await mail('message/' + encodeURIComponent(id));
  const code = message.Text.match(/\b\d{6}\b/)?.[0];
  if (!code) throw new Error('The delivered message did not contain a six-digit code');
  await ui(page, 'code').fill(code);
  const [verified, loaded] = await Promise.all([
    page.waitForResponse('**/api/auth/verify', { timeout: 15_000 }),
    page.waitForResponse('**/api/conversations', { timeout: 20_000 }),
    ui(page, 'verify-code').click(),
  ]);
  expect(verified.status()).toBe(200);
  expect(loaded.status()).toBe(200);
  await expect(ui(page, 'account-dialog')).toBeHidden();
  await expect(ui(page, 'settings')).toContainText(email);
  await expect(page.locator('aside')).not.toContainText(/synced to account|on this device/i);
  await expect(ui(page, 'sync-error')).toHaveCount(0);
}

async function signOut(page) {
  await ui(page, 'settings').click();
  await ui(page, 'logout').click();
  await expect(ui(page, 'sign-in')).toBeVisible();
  await expect(ui(page, 'settings')).toHaveCount(0);
}

async function chooseTheme(page, theme) {
  const option = ui(page, 'theme-' + theme);
  const [saved] = await Promise.all([
    page.waitForResponse('**/api/account', { timeout: 15_000 }),
    option.click(),
  ]);
  expect(saved.status()).toBe(200);
  expect(saved.request().method()).toBe('POST');
  expect(saved.request().postDataJSON().theme).toBe(theme);
  expect((await saved.json()).account.theme).toBe(theme);
  await expect(option).toBeEnabled();
  await expect(option).toHaveAttribute('aria-pressed', 'true');
  await expect(ui(page, 'account-dialog')).toBeVisible();
}

async function closeSettings(page) {
  const dialog = ui(page, 'account-dialog');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function expectSavedDarkTheme(page) {
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  await ui(page, 'settings').click();
  await expect(ui(page, 'theme-dark')).toHaveAttribute('aria-pressed', 'true');
  await closeSettings(page);
}

async function startChat(page, title) {
  await ui(page, 'new-chat').click();
  await ui(page, 'composer').fill(title);
  await ui(page, 'send').click();
  await expect(ui(page, 'assistant-message')).toHaveText([reply]);
  await expect(ui(page, 'stop')).toBeHidden();
  await expect(ui(page, 'sync-error')).toHaveCount(0);
  await expect(chats(page).filter({ hasText: title })).toHaveCount(1);
}

async function openChat(page, title) {
  await chats(page).filter({ hasText: title }).click();
  await expect(ui(page, 'user-message')).toHaveText([title]);
  await expect(ui(page, 'assistant-message')).toHaveText([reply]);
}

async function action(page, name) {
  await ui(page, 'chat-actions').click();
  await ui(page, name).click();
}

test('email accounts sync across devices and keep guest and account histories separate',
  async ({ browser, page, baseURL }) => {
    test.setTimeout(150_000);
    // This suite creates disposable accounts and reads a private test mailbox.
    expect(['localhost', '127.0.0.1']).toContain(new URL(baseURL).hostname);
    expect(['localhost', '127.0.0.1', 'mailpit']).toContain(new URL(inbox).hostname);
    const suffix = randomUUID().slice(0, 12);
    const first = 'cedar-' + suffix + '@example.test';
    const second = 'linden-' + suffix + '@example.test';
    const local = 'Guest notebook ' + suffix;
    const notebook = 'Cedar notebook ' + suffix;
    const cedar = 'Cedar journal ' + suffix;
    const linden = 'Linden journal ' + suffix;

    let guestUploaded = false;
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/conversations/save' && request.postData()?.includes(local)) {
        guestUploaded = true;
      }
    });
    await page.goto('/');
    await startChat(page, local);
    await signIn(page, first);
    const nextCodeAt = Date.now() + 61_000;
    await expect(chats(page)).toHaveCount(0);
    await ui(page, 'settings').click();
    const settings = ui(page, 'account-dialog');
    await expect(settings).toBeVisible();
    await expect(settings.getByRole('textbox')).toHaveCount(0);
    await expect(settings.getByRole('button', { name: /save|copy guest chats/i })).toHaveCount(0);
    await chooseTheme(page, 'dark');
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await chooseTheme(page, 'light');
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
    await chooseTheme(page, 'system');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
    await chooseTheme(page, 'dark');
    await closeSettings(page);
    await page.reload();
    await expectSavedDarkTheme(page);

    await expect(chats(page)).toHaveCount(0);
    await startChat(page, notebook);
    await startChat(page, cedar);
    await action(page, 'archive');
    await expect(chats(page)).toHaveText([notebook]);
    await signOut(page);
    await expect(chats(page)).toHaveText([local]);
    await openChat(page, local);
    await ui(page, 'archived-chats').click();
    await expect(chats(page)).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(cedar);

    await signIn(page, second);
    await expect(chats(page)).toHaveCount(0);
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
    await ui(page, 'settings').click();
    await expect(ui(page, 'theme-system')).toHaveAttribute('aria-pressed', 'true');
    await closeSettings(page);
    await ui(page, 'archived-chats').click();
    await expect(chats(page)).toHaveCount(0);
    await ui(page, 'recent-chats').click();
    await startChat(page, linden);
    await expect(chats(page)).toHaveText([linden]);

    // Honor the server's 60-second per-address cooldown without replaying a request.
    await delay(Math.max(0, nextCodeAt - Date.now()));
    const other = await browser.newContext({ baseURL, colorScheme: 'light' });
    try {
      const fresh = await other.newPage();
      await fresh.goto('/');
      await expect(chats(fresh)).toHaveCount(0);
      await signIn(fresh, first);
      await expectSavedDarkTheme(fresh);
      await expect(chats(fresh)).toHaveText([notebook]);
      await openChat(fresh, notebook);
      await ui(fresh, 'archived-chats').click();
      await expect(chats(fresh)).toHaveText([cedar]);
      await openChat(fresh, cedar);
      await action(fresh, 'archive');
      await ui(fresh, 'recent-chats').click();
      await expect(chats(fresh)).toHaveCount(2);
      await openChat(fresh, cedar);
      await action(fresh, 'delete');
      await ui(fresh, 'confirm').click();
      await expect(chats(fresh)).toHaveText([notebook]);
      await fresh.reload();
      await expect(chats(fresh)).toHaveText([notebook]);
      await ui(fresh, 'archived-chats').click();
      await expect(chats(fresh)).toHaveCount(0);
      await signOut(fresh);
      await fresh.reload();
      await expect(ui(fresh, 'sign-in')).toBeVisible();
      await expect(chats(fresh)).toHaveCount(0);
    } finally {
      await other.close();
    }

    await page.reload();
    await expect(chats(page)).toHaveText([linden]);
    await openChat(page, linden);
    await signOut(page);
    await expect(chats(page)).toHaveText([local]);
    await openChat(page, local);
    expect(guestUploaded).toBe(false);
  });

test('account chats sync without keys and changing identity clears connections', async ({ page, baseURL }) => {
  expect(['localhost', '127.0.0.1', 'mailpit']).toContain(new URL(inbox).hostname);
  const workspace = await providerWorkspace(page, baseURL);
  const [model] = workspace.models;
  await selectModel(workspace, model);
  await addKey(workspace, model.provider);
  await signIn(page, 'model-' + randomUUID() + '@example.test');
  await expect(ui(page, 'key-manager')).toHaveText('Add key');
  await exerciseProviders(workspace, true);

  const loaded = page.waitForResponse('**/api/conversations');
  await page.reload();
  const history = await (await loaded).json();
  expect(history).toHaveLength(3);
  expect(JSON.stringify(history).includes('mp-synthetic-')).toBe(false);
  await expect(chats(page)).toHaveCount(3);
  await expect(ui(page, 'key-manager')).toHaveText('Add key');
  await ui(page, 'clear-history').click();
  await ui(page, 'confirm').click();
  await expect(chats(page)).toHaveCount(0);

  await selectModel(workspace, model);
  await addKey(workspace, model.provider);
  await signOut(page);
  await expect(ui(page, 'key-manager')).toHaveText('Add key');
  await selectModel(workspace, model);
  await expect(ui(page, 'model-status')).toHaveText('Demo');
  expect(workspace.attempts).toHaveLength(3);
  await checkPrivacy(workspace);
});

import { expect, test } from '@playwright/test';
import {
  addKey, checkPrivacy, exerciseProviders, providerWorkspace, selectModel, sendFixture,
} from './provider-fixture.mjs';

test.use({ screenshot: 'off', trace: 'off', video: 'off', serviceWorkers: 'block' });

test('guest keys stay in one tab and do not enter history or exports', async ({ page, baseURL }) => {
  const workspace = await providerWorkspace(page, baseURL);
  await exerciseProviders(workspace);
  const another = await page.context().newPage();
  await another.goto('/');
  await expect(another.getByTestId('key-manager')).toHaveText('Add key');
  await expect(another.getByTestId('conversation')).toHaveCount(3);
  await another.close();
  await expect(page.getByTestId('model-status')).toHaveText('Live');
  await page.reload();
  await expect(page.getByTestId('model-status')).toHaveText('Demo');
  await expect(page.getByTestId('key-manager')).toHaveText('Add key');
  for (const model of workspace.models) {
    await selectModel(workspace, model);
    await expect(page.getByTestId('model-status')).toHaveText('Demo');
  }
  expect(workspace.attempts).toHaveLength(3);
  await checkPrivacy(workspace);
});

test('replacing and removing one key preserves the other provider and isolates context', async ({ page, baseURL }) => {
  const workspace = await providerWorkspace(page, baseURL);
  const [first, second] = workspace.models;
  await selectModel(workspace, first);
  await addKey(workspace, first.provider);
  await sendFixture(workspace, first);
  await addKey(workspace, first.provider);
  await sendFixture(workspace, first);
  await selectModel(workspace, second);
  await addKey(workspace, second.provider);
  await sendFixture(workspace, second);
  await selectModel(workspace, first);
  await sendFixture(workspace, first);
  await page.getByTestId('key-manager').click();
  await page.getByTestId('key-clear').click();
  await expect(page.getByTestId('model-status')).toHaveText('Demo');
  await sendFixture(workspace, null);
  await selectModel(workspace, second);
  await expect(page.getByTestId('model-status')).toHaveText('Live');
  await sendFixture(workspace, second);
  await checkPrivacy(workspace);
});

for (const choice of ['demo-history', 'confirm-history']) {
  test('reopening an older chat waits for consent before sending: ' + choice, async ({ page, baseURL }) => {
    const workspace = await providerWorkspace(page, baseURL);
    const [model] = workspace.models;
    await sendFixture(workspace, null);
    await selectModel(workspace, model);
    await addKey(workspace, model.provider);
    await page.getByTestId('conversation').click();
    const question = 'Continue the earlier conversation';
    await page.getByTestId('composer').fill(question);
    await page.getByTestId('send').click();
    await expect(page.getByTestId('confirm-history')).toBeVisible();
    expect(workspace.attempts).toHaveLength(1);
    await page.getByTestId(choice).click();
    await expect(page.getByTestId('assistant-message')).toHaveText(['Offline reply 1', 'Offline reply 2']);
    const live = choice === 'confirm-history';
    expect(workspace.attempts).toHaveLength(2);
    expect(workspace.attempts[1]).toMatchObject({
      model: live ? model.id : 'demo', keyFor: live ? model.provider : null,
      messages: [
        { role: 'user', content: 'Offline question 1' },
        { role: 'assistant', content: 'Offline reply 1' },
        { role: 'user', content: question },
      ],
    });
    await checkPrivacy(workspace);
  });
}

for (const [code, expected] of [
  ['invalid_key', /rejected your API key/i],
  ['provider_quota', /quota/i],
  ['provider_unavailable', /provider is unavailable/i],
  ['model_unavailable', /model is unavailable/i],
  ['provider_rejected', /provider rejected this request/i],
  ['stream_failed', /interrupted/i],
]) {
  test('shows ' + code + ' without falling back or replaying', async ({ page, baseURL }) => {
    const workspace = await providerWorkspace(page, baseURL);
    const [model] = workspace.models;
    workspace.scenario.failure = code;
    await selectModel(workspace, model);
    await addKey(workspace, model.provider);
    await sendFixture(workspace, model);
    await expect(page.getByTestId('error')).toContainText(expected);
    await expect(page.locator('body')).not.toContainText('Untrusted provider diagnostic');
    await expect(page.getByTestId('assistant-message')).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('conversation')).toHaveCount(1);
    expect(workspace.attempts).toHaveLength(1);
    await checkPrivacy(workspace);
  });
}

test.describe('mobile provider controls', () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  test('a keyless model runs the demo until a matching key is added', async ({ page, baseURL }) => {
    const workspace = await providerWorkspace(page, baseURL);
    const google = workspace.models.find(model => model.provider === 'google');
    await selectModel(workspace, google);
    await expect(page.getByTestId('model-status')).toHaveText('Demo');
    await sendFixture(workspace, null);
    await addKey(workspace, google.provider);
    await sendFixture(workspace, google);
    await expect(page.getByTestId('composer')).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await checkPrivacy(workspace);
  });
});

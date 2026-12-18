import { expect, test } from '@playwright/test';

const authorization = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture&state=sample';
const hosted = 'https://modelport.example.test';
const ui = (page, name) => page.getByTestId(name);
const alert = page => ui(page, 'account-dialog').getByRole('alert');
test.use({ serviceWorkers: 'block', screenshot: 'off', trace: 'off', video: 'off' });

// Exercise the production app with synthetic bootstrap and sign-in responses.
// Intercept the whole context so even a new tab cannot reach an external site.
async function mockSignIn({ page, baseURL }, {
  email = true, google = true, url = authorization, mailUnavailable = false,
} = {}) {
  const local = new URL(baseURL);
  expect(['127.0.0.1', 'localhost']).toContain(local.hostname);
  const actions = [];
  const external = [];
  await page.context().route('**/*', async route => {
    const request = route.request();
    const target = new URL(request.url());
    if (target.origin !== local.origin && target.origin !== hosted) {
      external.push(request);
      return route.fulfill({ contentType: 'text/plain', body: 'Mock destination' });
    }
    if (!target.pathname.startsWith('/api/')) {
      if (target.origin === local.origin) return route.continue();
      // Exercise hosted-only text using the disposable local build for all assets.
      const response = await page.request.get(local.origin + target.pathname + target.search, { maxRedirects: 0 });
      return route.fulfill({ response });
    }
    if (target.pathname === '/api/bootstrap') {
      return route.fulfill({ json: {
        available: true, model: 'demo', catalog: [], sessionActive: false, account: null,
        googleEnabled: google, authEnabled: email, turnstileSiteKey: 'mock-site', csrfToken: 'mock-csrf',
        limits: { maxMessages: 31, maxMessageChars: 4000, maxContextChars: 16000,
          maxInputBytes: 65536, contextTokens: 0, maxOutputTokens: 0 },
      } });
    }
    actions.push(request);
    if (target.pathname === '/api/auth/google') {
      return route.fulfill(url ? { json: { url } } : { status: 503 });
    }
    if (target.pathname === '/api/auth/request') {
      if (!mailUnavailable) return route.fulfill({ status: 202 });
      mailUnavailable = false;
      return route.fulfill({ status: 503, contentType: 'application/problem+json', json: {
        status: 503, code: 'mail_unavailable', detail: 'Email sign-in is temporarily unavailable. Try again later.',
      } });
    }
    return route.fulfill({ status: 404 });
  });
  return { actions, external };
}

function checkPost(actions, path, body) {
  expect(actions).toHaveLength(1);
  const [request] = actions;
  expect(new URL(request.url()).pathname).toBe(path);
  expect(request.method()).toBe('POST');
  expect(request.headers()['x-csrf-token']).toBe('mock-csrf');
  expect(request.postDataJSON()).toEqual(body);
}

test('Google sign-in posts CSRF before navigating to the authorization page', async ({ page, baseURL }) => {
  const { actions, external } = await mockSignIn({ page, baseURL });
  await page.goto('/');
  await ui(page, 'sign-in').click();
  await expect(ui(page, 'privacy-link')).toHaveAttribute('href', '/privacy');
  const notice = page.waitForEvent('popup');
  await ui(page, 'privacy-link').click();
  const privacy = await notice;
  await expect(privacy.getByRole('heading', { level: 1 })).toHaveText('Privacy notice');
  await privacy.close();
  await expect(ui(page, 'google-sign-in')).toHaveAccessibleName('Sign in with Google');
  await expect(ui(page, 'email')).toBeVisible();
  await ui(page, 'google-sign-in').click();
  await expect(page).toHaveURL(authorization);
  checkPost(actions, '/api/auth/google', {});
  expect(external).toHaveLength(1);
  expect(external[0].isNavigationRequest()).toBe(true);
  expect(external[0].method()).toBe('GET');
  expect(external[0].url()).toBe(authorization);
});

test('a failed Google start on mobile leaves the sign-in dialog usable', async ({ page, baseURL }) => {
  const { actions, external } = await mockSignIn({ page, baseURL }, { url: null });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  await ui(page, 'sidebar-toggle').click();
  await ui(page, 'sign-in').click();
  await ui(page, 'google-sign-in').click();
  await expect(alert(page)).toBeVisible();
  await expect(ui(page, 'google-sign-in')).toBeEnabled();
  await expect(ui(page, 'email')).toBeEditable();
  await expect(page).toHaveURL('/');
  checkPost(actions, '/api/auth/google', {});
  expect(external).toHaveLength(0);
});

for (const [result, message] of [['cancelled', /canceled/i], ['failed', /couldn.t/i]]) {
  test('Google callback status ' + result + ' is shown once without retrying', async ({ page, baseURL }) => {
    const { actions, external } = await mockSignIn({ page, baseURL }, { email: false });
    await page.goto('/?signin=' + result);
    await expect(alert(page)).toContainText(message);
    await expect(ui(page, 'email')).toHaveCount(0);
    await expect(ui(page, 'google-sign-in')).toBeEnabled();
    await expect(page).toHaveURL('/');
    await page.reload();
    await expect(ui(page, 'sign-in')).toBeVisible();
    await expect(ui(page, 'account-dialog')).toBeHidden();
    expect(actions).toHaveLength(0);
    expect(external).toHaveLength(0);
  });
}

for (const url of [
  'http://accounts.google.com/o/oauth2/v2/auth',
  'https://accounts.google.com.example.test/o/oauth2/v2/auth',
  'https://user@accounts.google.com/o/oauth2/v2/auth',
  'https://accounts.google.com:444/o/oauth2/v2/auth',
  'https://accounts.google.com/other',
  'https://accounts.google.com/o/oauth2/v2/auth#fragment',
]) {
  test('Google sign-in rejects ' + url, async ({ page, baseURL }) => {
    const { actions, external } = await mockSignIn({ page, baseURL }, { url });
    await page.goto('/');
    await ui(page, 'sign-in').click();
    await ui(page, 'google-sign-in').click();
    await expect(alert(page)).toBeVisible();
    await expect(ui(page, 'google-sign-in')).toBeEnabled();
    await expect(page).toHaveURL('/');
    checkPost(actions, '/api/auth/google', {});
    expect(external).toHaveLength(0);
  });
}

async function mockEmailChallenge(page) {
  await page.addInitScript(() => {
    let attempts = 0;
    window.turnstile = {
      render(element, options) {
        const token = [options.sitekey, options.action, ++attempts].join('-');
        queueMicrotask(() => options.callback(token));
        return 'test-widget';
      },
      remove() {},
    };
  });
}

for (const { mobile, google } of [
  { mobile: false, google: true },
  { mobile: true, google: false },
]) {
  test.describe(mobile ? 'mobile, email only' : 'desktop, email and Google', () => {
    if (mobile) test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
    test('public chat and sign-in omit device, sync and invitation notices', async ({ page, baseURL }) => {
      const { actions, external } = await mockSignIn({ page, baseURL }, { google });
      await page.goto(hosted);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('How can I help you?');
      await expect(ui(page, 'composer')).toHaveAttribute('placeholder', 'Ask anything');
      await expect(ui(page, 'model-status')).toHaveText('Demo');
      await expect(page.locator('main')).not.toContainText(/fixed response|enter to send|chats sync|history stays/i);
      if (mobile) await ui(page, 'sidebar-toggle').click();
      await expect(ui(page, 'sign-in')).toHaveText('Sign in');
      await expect(page.locator('aside')).not.toContainText(/on this device|guest chats|your chats will appear|sync chats/i);
      await ui(page, 'sign-in').click();
      const dialog = ui(page, 'account-dialog');
      await expect(dialog).toHaveAccessibleName('Sign in');
      await expect(dialog).not.toContainText(/invit|sync chats|guest chats|mailpit/i);
      await expect(ui(page, 'email')).toHaveAccessibleName('Email address');
      await expect(ui(page, 'email')).toHaveAttribute('placeholder', 'Email address');
      await expect(ui(page, 'request-code')).toHaveText('Send code');
      expect(actions).toHaveLength(0);
      expect(external).toHaveLength(0);
    });

    test('email outage keeps the address and retries only on request', async ({ page, baseURL }) => {
      const { actions, external } = await mockSignIn({ page, baseURL }, { mailUnavailable: true, google });
      await mockEmailChallenge(page);
      await page.goto(hosted);
      if (mobile) await ui(page, 'sidebar-toggle').click();
      await ui(page, 'sign-in').click();
      const dialog = ui(page, 'account-dialog');
      const email = 'reader@example.test';
      await ui(page, 'email').fill(email);
      await ui(page, 'request-code').click();
      await expect(alert(page)).toHaveText(google
        ? 'Email is unavailable. Try again or sign in with Google.'
        : 'Email is unavailable. Try again later.');
      await expect(ui(page, 'code')).toHaveCount(0);
      await expect(ui(page, 'email')).toHaveValue(email);
      await expect(ui(page, 'request-code')).toBeEnabled();
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      if (google) await expect(ui(page, 'google-sign-in')).toBeEnabled();
      else await expect(ui(page, 'google-sign-in')).toHaveCount(0);
      checkPost(actions, '/api/auth/request', { email });
      await ui(page, 'request-code').click();
      await expect(dialog).toHaveAccessibleName('Check your email');
      await expect(dialog).toContainText('10 minutes');
      await expect(dialog).not.toContainText(/invit/i);
      await expect(alert(page)).toHaveCount(0);
      await expect(ui(page, 'code')).toBeEditable();
      checkPost(actions.slice(1), '/api/auth/request', { email });
      expect(actions.map(r => r.headers()['x-turnstile-token'])).toEqual(['mock-site-email-1', 'mock-site-email-2']);
      expect(external).toHaveLength(0);
    });
  });
}

test('email-only sign-in sends a challenge token for the email action', async ({ page, baseURL }) => {
  const { actions, external } = await mockSignIn({ page, baseURL }, { google: false });
  await mockEmailChallenge(page);
  await page.goto('/');
  await ui(page, 'sign-in').click();
  await expect(ui(page, 'google-sign-in')).toHaveCount(0);
  const email = 'reader@example.test';
  await ui(page, 'email').fill(email);
  await ui(page, 'request-code').click();
  await expect(ui(page, 'code')).toBeVisible();
  checkPost(actions, '/api/auth/request', { email });
  expect(actions[0].headers()['x-turnstile-token']).toBe('mock-site-email-1');
  expect(external).toHaveLength(0);
});

test('a failed email challenge prevents sending the address', async ({ page, baseURL }) => {
  const { actions, external } = await mockSignIn({ page, baseURL });
  await page.addInitScript(() => {
    window.turnstile = {
      render(element, options) {
        queueMicrotask(() => options['error-callback']());
        return 'test-widget';
      },
      remove() {},
    };
  });
  await page.goto('/');
  await ui(page, 'sign-in').click();
  await ui(page, 'email').fill('reader@example.test');
  await ui(page, 'request-code').click();
  await expect(alert(page)).toBeVisible();
  await expect(ui(page, 'request-code')).toBeEnabled();
  expect(actions).toHaveLength(0);
  expect(external).toHaveLength(0);
});

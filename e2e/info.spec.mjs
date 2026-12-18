import { expect, test } from '@playwright/test';

// Full Chromium includes an inline PDF viewer. The headless shell only downloads.
test.use({ channel: 'chromium' });

test('both résumé URLs serve the same inline PDF with HEAD and byte ranges', async ({ request }) => {
  const app = await request.get('/');
  const policy = app.headers()['content-security-policy'];
  expect(policy).toContain("object-src 'none'");
  const legacy = await request.head('/ModelPort-Technical-Resume.pdf', { maxRedirects: 0 });
  expect(legacy.status()).toBe(301);
  expect(legacy.headers()['location']).toBe('/info');
  let original;
  for (const path of ['/info', '/info/']) {
    const pdf = await request.get(path, { maxRedirects: 0 });
    expect(pdf.status()).toBe(200);
    const data = await pdf.body();
    expect(data.subarray(0, 5).toString()).toBe('%PDF-');
    expect(data.subarray(-64).toString()).toMatch(/%%EOF\s*$/);
    if (original) expect(data.equals(original)).toBe(true);
    original = data;
    const head = await request.head(path, { maxRedirects: 0 });
    expect(head.status()).toBe(200);
    expect((await head.body()).length).toBe(0);
    for (const res of [pdf, head]) {
      expect(res.headers()).toMatchObject({
        'content-type': 'application/pdf',
        'content-length': String(data.length),
        'content-disposition': 'inline; filename="Chatport-Technical-Resume.pdf"',
        'accept-ranges': 'bytes',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'content-security-policy': policy,
      });
    }
    const partial = await request.get(path, { headers: { Range: 'bytes=0-4' }, maxRedirects: 0 });
    expect(partial.status()).toBe(206);
    expect(partial.headers()['content-range']).toBe('bytes 0-4/' + data.length);
    expect((await partial.body()).toString()).toBe('%PDF-');
  }
});

async function openResume(page, name) {
  const link = page.getByRole('link', { name, exact: true });
  await expect(link).toHaveAttribute('href', '/info');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', /\bnoopener\b/);
  const [pdf] = await Promise.all([page.waitForEvent('popup'), link.click()]);
  try {
    await expect(pdf).toHaveURL('/info');
    await expect.poll(() => pdf.evaluate(() => document.contentType)).toBe('application/pdf');
    expect(await pdf.evaluate(() => window.opener === null)).toBe(true);
  } finally {
    await pdf.close();
  }
}

test('chat and privacy open the PDF in a separate tab without losing a draft', async ({ page, context }) => {
  const posts = [];
  context.on('request', req => { if (req.method() === 'POST') posts.push(req.url()); });
  await page.goto('/');
  await expect(page).toHaveTitle('Chatport · Chat');
  const draft = 'Keep this draft in the chat workspace';
  const composer = page.getByTestId('composer');
  await composer.fill(draft);
  await openResume(page, 'Tech stack');
  await expect(page).toHaveURL('/');
  await expect(composer).toHaveValue(draft);

  const privacy = await context.newPage();
  await privacy.setViewportSize({ width: 320, height: 640 });
  await privacy.goto('/privacy');
  await expect(privacy).toHaveTitle('Privacy notice · Chatport');
  await openResume(privacy, 'Technical résumé (PDF)');
  await expect(privacy).toHaveURL('/privacy');
  await privacy.close();
  await expect(composer).toHaveValue(draft);
  expect(posts).toEqual([]);
});

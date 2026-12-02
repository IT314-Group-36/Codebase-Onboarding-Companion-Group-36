import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const web = 'http://127.0.0.1:5174';
const small = process.env.NFT_SMALL_REPO;
const large = process.env.NFT_LARGE_REPO;

test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) => (
    new URL(route.request().url()).origin === web ? route.continue() : route.abort()
  ));
});

async function signIn(context) {
  await context.addCookies([{
    name: 'session', value: process.env.NFT_OWNER, url: web, httpOnly: true, sameSite: 'Lax',
  }]);
}

test('login and authenticated dashboard render through Nginx @smoke', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome to CODEVERSE' })).toBeVisible();
  await signIn(context);
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: /^Welcome/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your project' })).toBeVisible();
});

test('large Explorer and dependency graph remain usable', async ({ page, context }) => {
  await signIn(context);
  await page.goto(`/explorer/${large}`);
  const filter = page.getByPlaceholder('Search files...');
  await filter.fill('component_2099');
  const file = page.getByRole('treeitem', { name: 'component_2099.py' });
  await expect(file).toBeVisible();
  await file.press('Enter');
  await expect(file).toHaveAttribute('aria-selected', 'true');

  await page.goto(`/dependencies/${large}`);
  await page.getByRole('button', { name: 'Expand all module branches' }).click();
  const nodes = page.getByRole('button', { name: /^Module:/ });
  await expect.poll(() => nodes.count()).toBeGreaterThan(10);
  await page.getByRole('button', { name: 'Fit graph to viewport' }).click();
});

test('mobile dashboard and Explorer fit the viewport and expose the file drawer', async ({ page, context }) => {
  await signIn(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: /^Welcome/ })).toBeVisible();
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  await expect.poll(overflow).toBeLessThanOrEqual(0);

  await page.goto(`/explorer/${large}`);
  await page.getByRole('button', { name: 'Files', exact: true }).click();
  await expect(page.getByPlaceholder('Search files...')).toBeInViewport();
  await expect.poll(overflow).toBeLessThanOrEqual(0);
});

test('Q&A automatically retries a disconnected request and receives a real impact stream', async ({ page, context }) => {
  await signIn(context);
  await page.goto(`/qa/${small}`);
  const query = 'What would break if I change component_0000?';
  const streamPath = `/api/repos/${small}/ask/stream`;
  const conversation = page.getByRole('log', { name: 'Conversation' });
  // The browsers share the seeded account, so give each trial a fresh chat.
  await page.getByRole('button', { name: 'New chat' }).click();
  await expect(conversation.getByText(query, { exact: true })).toHaveCount(0);
  await page.route(`**${streamPath}`, (route) => route.abort('internetdisconnected'), { times: 1 });
  await page.getByRole('textbox', { name: 'Ask a question about this codebase' }).fill(query);
  const [failed, response] = await Promise.all([
    page.waitForEvent('requestfailed', (request) => request.url().endsWith(streamPath)),
    page.waitForResponse((result) => result.url().endsWith(streamPath)),
    page.getByRole('button', { name: 'Ask', exact: true }).click(),
  ]);
  expect(failed.method()).toBe('POST');
  expect(response.ok()).toBe(true);
  expect(response.headers()['content-type']).toContain('text/event-stream');
  const body = await response.text();
  expect(body).toMatch(/"type":\s*"result"/);
  expect(body).toMatch(/"type":\s*"done"/);
  await expect(conversation).toContainText('likely to affect');
  await expect(conversation.getByText(query, { exact: true })).toHaveCount(1);
});

for (const [screen, path, ready] of [
  ['dashboard', '/dashboard', (page) => page.getByRole('heading', { name: 'Your project' })],
  ['Explorer', `/explorer/${large}`, (page) => page.getByRole('tree')],
  ['Q&A', `/qa/${small}`, (page) => page.getByRole('textbox', { name: 'Ask a question about this codebase' })],
]) {
  test(`axe accessibility: ${screen}`, async ({ page, context, browserName }, testInfo) => {
    test.skip(browserName !== 'chromium', 'Use Chromium for the automated axe sweep');
    await signIn(context);
    await page.goto(path);
    await expect(ready(page)).toBeVisible();
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    const findings = violations.map(({ id, impact, nodes }) => ({
      id, impact, selectors: nodes.map(({ target }) => target),
    }));
    await testInfo.attach('axe findings', { body: JSON.stringify(findings), contentType: 'application/json' });
    expect(findings.filter(({ impact }) => ['critical', 'serious'].includes(impact))).toEqual([]);
  });
}

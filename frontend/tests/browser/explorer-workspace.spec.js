import { expect, test } from '@playwright/test';
import { mockApi, repo, source } from './fixtures';

test('sidebar controls sit by the logo and collapsing them leaves more room for source', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await mockApi(page);
  await page.goto('/explorer/1');

  const code = page.getByRole('region', { name: 'Source code' });
  await expect(code).toContainText('Application entry');
  const sidebar = page.getByRole('complementary', { name: 'Application Navigation' });
  const brand = sidebar.locator('.cv-sidebar__brand-box');
  const collapse = brand.getByRole('button', { name: 'Collapse sidebar' });
  await expect(collapse).toBeVisible();
  const nav = sidebar.getByRole('navigation');
  expect(await nav.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true);

  const originalWidth = (await code.boundingBox()).width;
  await collapse.click();
  await expect(brand.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await expect.poll(async () => (await code.boundingBox()).width).toBeGreaterThan(originalWidth);

  const files = page.getByRole('button', { name: 'Files', exact: true });
  await files.click();
  await expect(files).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('complementary', { name: 'Repository File Tree' })).toBeHidden();
});

for (const width of [1024, 390]) {
  test(`Explorer shows explanations, technical details and impact results at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await mockApi(page, {
      'GET /api/repos/1/explain': { kind: 'file', explanation: { summary: 'This file starts the application.' }, source: 'llm' },
      'GET /api/repos/1/impact': { depth: 3, explanation: 'Changing this file affects startup.' },
    });
    await page.goto('/explorer/1?file=src/app.js');
    const toolbar = page.locator('.cv-code-head');
    const explain = toolbar.getByRole('button', { name: 'Explain this file' });
    const code = page.getByRole('region', { name: 'Source code' });
    await expect(code).toContainText('Application entry');
    const codeWidth = (await code.boundingBox()).width;

    await explain.click();
    const details = page.getByRole('complementary', { name: 'Module details' });
    await expect(details.getByText('This file starts the application.')).toBeInViewport();
    expect((await code.boundingBox()).width).toBe(codeWidth);
    await page.keyboard.press('Escape');
    await expect(explain).toBeFocused();
    await expect(details).toBeHidden();

    await toolbar.getByRole('button', { name: 'Show technical details' }).click();
    await expect(details.getByRole('heading', { name: 'Purpose' })).toBeVisible();
    await details.getByRole('button', { name: 'Close file panel' }).click();

    await toolbar.getByRole('button', { name: 'Impact Analysis' }).click();
    const report = page.getByRole('complementary', { name: 'Impact analysis' });
    await expect(report.getByText('Changing this file affects startup.')).toBeInViewport();
  });
}

test('Copy is disabled for empty source and copies real source', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text) => { window.lastCopiedSource = text; } },
    });
  });
  await mockApi(page, {
    'GET /api/repos/1/source/src/helpers.js': { content: '' },
  });
  const copy = page.getByRole('button', { name: 'Copy', exact: true });
  await page.goto('/explorer/1?file=src/helpers.js');
  await expect(page.getByText('No source content is available for this file.')).toBeVisible();
  await expect(copy).toBeDisabled();

  await page.goto('/explorer/1?file=src/app.js');
  await copy.click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => window.lastCopiedSource)).toBe(source);
});

for (const repositories of [[repo], []]) {
  test(`404 Explorer shortcut handles ${repositories.length ? 'a ready repository' : 'no repositories'}`, async ({ page }) => {
    await mockApi(page, { 'GET /api/repos': repositories });
    await page.goto('/missing-page');
    await page.getByRole('button', { name: 'Code Explorer', exact: true }).click();
    if (repositories.length) {
      await expect(page).toHaveURL(/\/explorer\/1$/);
      await expect(page.getByRole('region', { name: 'Source code' })).toContainText('Application entry');
    } else {
      await expect(page).toHaveURL(/\/explorer$/);
      await expect(page.getByRole('heading', { name: 'Connect a repository first' })).toBeVisible();
    }
  });
}

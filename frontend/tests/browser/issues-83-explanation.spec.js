import { expect, test } from '@playwright/test';
import { mockApi } from './fixtures';

const relationshipOnly = {
  kind: 'file',
  path: 'src/app.js',
  explanation: null,
  warnings: ['No LLM API key is set (LLM_API_KEY): showing relationships only.'],
  relationships: { uses: ['src/helpers.js'], uses_total: 1, used_by: [], used_by_total: 0 },
  relationship_summary: 'This file uses src/helpers.js.',
  source: 'none',
  caveat: 'Relationships come from static analysis.',
};

test('explains missing prose while static relationship chips remain usable', async ({ page }) => {
  const explainedFiles = [];
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page, {
    'GET /api/repos/1/explain': (route, url) => {
      const file = url.searchParams.get('file');
      explainedFiles.push(file);
      return route.fulfill({ json: file === 'src/app.js' ? relationshipOnly : { ...relationshipOnly, path: file, relationships: {} } });
    },
  });

  await page.goto('/explorer/1?file=src%2Fapp.js');
  await page.getByRole('button', { name: 'Show technical details' }).click();
  const card = page.locator('.cv-expl').first();
  await card.getByRole('button', { name: 'Explain this file' }).click();
  await expect(card.getByRole('status')).toContainText('plain-English explanation is unavailable');
  await expect(card.getByRole('status')).toContainText('static AST graph');
  await expect.poll(() => explainedFiles).toContain('src/app.js');
  const chip = card.getByRole('button', { name: 'src/helpers.js' });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(page.locator('.cv-code-head__path')).toHaveText('src/helpers.js');
});

test('shows a live Retry-After countdown after an explanation request is rate limited', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page, {
    'GET /api/repos/1/explain': (route) => route.fulfill({
      status: 429,
      headers: { 'Retry-After': '5', 'Content-Type': 'application/json' },
      body: JSON.stringify({ detail: 'Rate limited' }),
    }),
  });

  await page.goto('/explorer/1?file=src%2Fapp.js');
  await page.getByRole('button', { name: 'Show technical details' }).click();
  const card = page.locator('.cv-expl').first();
  await card.getByRole('button', { name: 'Explain this file' }).click();
  const countdown = card.getByRole('status');
  await expect(countdown).toHaveText('You can retry in 5 seconds.');
  await expect(countdown).toHaveText('You can retry in 4 seconds.', { timeout: 3000 });
});

test('retry after a failed regeneration bypasses the saved explanation', async ({ page }) => {
  const attempts = [];
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page, {
    'GET /api/repos/1/explain': (route, url) => {
      attempts.push(url.searchParams.get('refresh'));
      if (attempts.length === 2) return route.fulfill({ status: 429, json: { detail: 'Rate limited' } });
      const summary = attempts.length === 1 ? 'Saved explanation' : 'Regenerated explanation';
      return route.fulfill({ json: { ...relationshipOnly, explanation: { summary }, source: 'llm' } });
    },
  });
  await page.goto('/explorer/1?file=src%2Fapp.js');
  await page.getByRole('button', { name: 'Show technical details' }).click();
  const card = page.locator('.cv-expl').first();
  await card.getByRole('button', { name: 'Explain this file' }).click();
  await card.getByRole('button', { name: 'Regenerate explanation' }).click();
  await card.getByRole('button', { name: 'Try again' }).click();
  await expect(card).toContainText('Regenerated explanation');
  expect(attempts).toEqual([null, 'true', 'true']);
});

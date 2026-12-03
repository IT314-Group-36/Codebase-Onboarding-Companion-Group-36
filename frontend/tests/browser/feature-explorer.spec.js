import { expect, test } from '@playwright/test';
import { deferred, fail, mockApi, repo, source } from './fixtures';

const base = '/api/repos/1/feature-explorer';
const commit = 'a'.repeat(40);
const currentRepo = { ...repo, commit_sha: commit };

function walkthrough(id, title) {
  return {
    id,
    title,
    feature_query: 'How does the app start?',
    commit_sha: commit,
    completed_steps: 0,
    total_steps: 1,
    steps: [{
      step_id: 'step-1',
      order: 1,
      title: `${title} step`,
      component_type: 'frontend',
      file_path: 'src/app.js',
      start_line: 2,
      end_line: 3,
      relationship_type: 'none',
      completed: false,
    }],
  };
}

test('long source paths and actions fit the walkthrough at phone and desktop widths', async ({ page }) => {
  const saved = walkthrough(1, 'LongWalkthroughTitle'.repeat(12));
  saved.steps[0].file_path = 'Binary-Search-Trees/Search_in_a_Binary_Search_Tree.cpp';
  saved.steps[0].symbol_name = 'LongUnbrokenSymbolName'.repeat(8);
  await mockApi(page, {
    'GET /api/repos/1': currentRepo,
    [`GET ${base}`]: [saved],
    [`GET ${base}/1`]: saved,
  });
  await page.goto('/feature-explorer/1');

  for (const width of [320, 1100, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const selector of ['.fe-source-box__path code', '.fe-followup__form button', '.fe-progress-pill']) {
      const element = page.locator(selector);
      await expect(element).toBeVisible();
      await expect.poll(() => element.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const card = node.closest('.fe-source-box, .fe-followup__form, .fe-walkthrough__header');
        const limit = Math.min(card.getBoundingClientRect().right, document.documentElement.clientWidth);
        return Math.max(node.getBoundingClientRect().right, range.getBoundingClientRect().right) - limit;
      })).toBeLessThanOrEqual(1);
    }
  }
});

test('can retry loading, generating, and asking a follow-up after temporary failures', async ({ page }) => {
  const saved = walkthrough(1, 'App startup');
  let loads = 0;
  let generations = 0;
  let followUps = 0;
  await mockApi(page, {
    'GET /api/repos/1': currentRepo,
    [`GET ${base}`]: (route) => ++loads === 1 ? fail(route, 503, 'Service unavailable') : route.fulfill({ json: [] }),
    [`POST ${base}/generate`]: (route) => {
      expect(route.request().postDataJSON().query).toBe('How does startup work?');
      return ++generations === 1 ? fail(route, 429, 'Rate limited') : route.fulfill({ status: 201, json: saved });
    },
    [`POST ${base}/1/follow-up`]: (route) => {
      expect(route.request().postDataJSON().question).toBe('What gets loaded?');
      return ++followUps === 1
        ? fail(route, 502, 'Provider unavailable')
        : route.fulfill({ json: { question: 'What gets loaded?', answer: 'The settings are loaded.' } });
    },
  });
  await page.goto('/feature-explorer/1');
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('searchbox', { name: 'Feature query' }).fill('How does startup work?');
  await page.getByRole('button', { name: 'Generate Walkthrough' }).click();
  await expect(page.getByRole('alert')).toContainText('Rate limited');
  await page.getByRole('button', { name: 'Try again' }).click();
  const draft = page.getByRole('textbox', { name: 'Follow-up question' });
  await draft.fill('What gets loaded?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Provider unavailable' })).toBeVisible();
  await expect(draft).toHaveValue('What gets loaded?');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('The settings are loaded.')).toBeVisible();
});

test('generates a walkthrough, saves progress, and confirms deletion', async ({ page }) => {
  let saved = null;
  await mockApi(page, {
    'GET /api/repos/1': currentRepo,
    [`GET ${base}`]: (route) => route.fulfill({ json: saved ? [saved] : [] }),
    [`POST ${base}/generate`]: async (route) => {
      expect(route.request().postDataJSON()).toEqual({ query: 'How does the app start?' });
      saved = walkthrough(1, 'App startup');
      await route.fulfill({ status: 201, json: saved });
    },
    [`GET ${base}/1`]: (route) => route.fulfill({ json: saved }),
    [`PATCH ${base}/1/steps/step-1`]: async (route) => {
      expect(route.request().postDataJSON()).toEqual({ completed: true });
      saved = { ...saved, completed_steps: 1, steps: [{ ...saved.steps[0], completed: true }] };
      await route.fulfill({ json: saved });
    },
    [`DELETE ${base}/1`]: async (route) => {
      saved = null;
      await route.fulfill({ status: 204 });
    },
  });
  await page.goto('/repository/1');
  await page.getByRole('link', { name: 'Feature Explorer' }).click();
  await expect(page.getByText('No saved walkthroughs yet for this repository.')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Feature query' }).fill('How does the app start?');
  await page.getByRole('button', { name: 'Generate Walkthrough' }).click();
  await expect(page.getByRole('heading', { name: 'App startup', exact: true })).toBeVisible();
  await expect(page.getByText('Verified relationship')).toHaveCount(0);
  await page.getByRole('button', { name: 'Mark step 1 complete', exact: true }).press('Enter');
  await expect(page.getByText('1 / 1 completed')).toBeVisible();

  await page.reload();
  await expect(page.getByText('1 / 1 completed')).toBeVisible();
  const deleteButton = page.getByRole('button', { name: 'Delete walkthrough App startup', exact: true });
  await deleteButton.press('Enter');
  const dialog = page.getByRole('alertdialog', { name: 'Delete this walkthrough?' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('1 / 1 completed')).toBeVisible();
  await deleteButton.click();
  await dialog.getByRole('button', { name: 'Delete walkthrough', exact: true }).click();
  await expect(page.getByText('No saved walkthroughs yet for this repository.')).toBeVisible();
});

test('keeps a pending follow-up tied to its walkthrough and opens its cited code', async ({ page }) => {
  const a = walkthrough(1, 'Startup');
  const b = walkthrough(2, 'Shutdown');
  const pending = deferred();
  const requested = deferred();
  await mockApi(page, {
    'GET /api/repos/1': currentRepo,
    'GET /api/repos/1/source/src/app.js': { content: source, commit_sha: commit },
    [`GET ${base}`]: [a, b],
    [`GET ${base}/1`]: a,
    [`GET ${base}/2`]: b,
    [`POST ${base}/1/follow-up`]: async (route) => {
      expect(route.request().postDataJSON()).toEqual({ step_id: 'step-1', question: 'Where does startup begin?' });
      requested.resolve();
      await pending.promise;
      await route.fulfill({ json: {
        step_id: 'step-1',
        question: 'Where does startup begin?',
        answer: 'It starts in `src/app.js`.',
        citations: [{ path: 'src/app.js', start_line: 2, end_line: 3 }],
      } });
    },
  });
  try {
    await page.goto('/feature-explorer/1');
    await page.getByRole('textbox', { name: 'Follow-up question' }).fill('Where does startup begin?');
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    await requested.promise;
    await page.getByText('Shutdown', { exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Shutdown', exact: true })).toBeVisible();
    const response = page.waitForResponse((res) => res.url().endsWith('/1/follow-up'));
    pending.resolve();
    await response;
    await expect(page.getByText('Q: Where does startup begin?')).toHaveCount(0);

    await page.getByText('Startup', { exact: true }).click();
    const answer = page.getByText('It starts in src/app.js.', { exact: true });
    await expect(answer).toBeVisible();
    await expect(answer.locator('code')).toHaveText('src/app.js');
    await page.getByRole('button', { name: 'src/app.js:2–3', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/explorer/1\\?file=src%2Fapp.js&commit=${commit}&line=2&end=3$`));
    await expect(page.locator('.cv-source-line--citation')).toHaveCount(2);
  } finally {
    pending.resolve();
  }
});

test('disables stale source actions and refuses an outdated source deep link', async ({ page }) => {
  const saved = walkthrough(1, 'Startup');
  const newerCommit = 'b'.repeat(40);
  await mockApi(page, {
    'GET /api/repos/1': { ...currentRepo, commit_sha: newerCommit },
    'GET /api/repos/1/source/src/app.js': { content: source, commit_sha: newerCommit },
    [`GET ${base}`]: [saved],
    [`GET ${base}/1`]: saved,
  });
  await page.goto('/feature-explorer/1');
  await expect(page.getByText('Source links and follow-ups are unavailable.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open in Code Explorer' })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'Follow-up question' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Mark Completed', exact: true })).toBeEnabled();

  await page.goto(`/explorer/1?file=src%2Fapp.js&commit=${commit}&line=2&end=3`);
  await expect(page.getByText(/The indexed source changed/)).toBeVisible();
  await expect(page.locator('.cv-source-line--citation')).toHaveCount(0);
});

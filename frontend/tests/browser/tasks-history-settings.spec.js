import { expect, test } from '@playwright/test';
import { deferred, fail, mockApi, repo, task, user } from './fixtures';

test('task status stays unchanged after a failed save and updates after a successful retry', async ({ page }) => {
  const pending = deferred();
  let attempts = 0;
  await mockApi(page, {
    'PATCH /api/repos/1/tasks/manual-1': async (route) => {
      expect(route.request().postDataJSON()).toEqual({ status: 'in-progress' });
      if (++attempts === 1) {
        await pending.promise;
        await fail(route, 500, 'Could not save task progress.');
      } else {
        await route.fulfill({ json: { ...task, status: 'in-progress' } });
      }
    },
  });
  try {
    await page.goto('/onboarding/1');
    const mark = page.getByRole('button', { name: 'Mark as in progress' });
    await mark.click();
    await expect(mark).toBeDisabled();
    pending.resolve();
    await expect(page.getByRole('alert')).toContainText('Could not save task progress.');
    await expect(mark).toBeEnabled();
    await mark.click();
    await expect(page.getByRole('button', { name: 'Mark as complete' })).toBeEnabled();
    expect(attempts).toBe(2);
  } finally {
    pending.resolve();
  }
});

test('editing a manual task stays open on failure, reloads the saved task, and respects filters', async ({ page }) => {
  let current = task;
  let rejectSave = true;
  await mockApi(page, {
    'GET /api/repos/1/tasks': (route) => route.fulfill({ json: { tasks: [current] } }),
    'PATCH /api/repos/1/tasks/manual-1': (route) => {
      if (rejectSave) return fail(route, 422, 'Could not save the edited task.');
      const { title, description, difficulty } = route.request().postDataJSON();
      current = { ...current, title, summary: description, difficulty };
      return route.fulfill({ json: current });
    },
  });
  await page.goto('/onboarding/1');
  await page.getByRole('button', { name: 'Expand task details' }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const title = page.getByRole('textbox', { name: 'Title', exact: true });
  await title.fill('Review the updated workbench');
  await page.getByRole('textbox', { name: 'Description', exact: true }).fill('Read the updated entry file.');
  const form = page.locator('form').filter({ has: title });
  await form.getByLabel('Difficulty').selectOption('hard');
  await page.getByRole('button', { name: 'Save Task' }).click();
  await expect(page.getByRole('alert')).toContainText('Could not save the edited task.');
  await expect(title).toHaveValue('Review the updated workbench');
  rejectSave = false;
  await page.getByRole('button', { name: 'Save Task' }).click();
  const edited = page.getByText('Review the updated workbench', { exact: true });
  await expect(edited).toBeVisible();
  const difficulty = page.getByRole('combobox', { name: 'Difficulty' });
  await difficulty.selectOption('easy');
  await expect(edited).toBeHidden();
  await difficulty.selectOption('hard');
  await expect(edited).toBeVisible();
  await page.getByRole('group', { name: 'Filter tasks by source' }).getByRole('button', { name: 'GitHub issues' }).click();
  await expect(edited).toBeHidden();
});

test('issue sync reloads the task list and an expanded issue can receive a guide', async ({ page }) => {
  const issue = { ...task, key: 'issue-4', source: 'issue', number: 4, title: 'Document the entry point' };
  const pending = deferred();
  let synced = false;
  await mockApi(page, {
    'GET /api/repos/1/tasks': (route) => route.fulfill({
      json: { tasks: synced ? [task, issue] : [task], sync: { status: synced ? 'ok' : 'never', fetched: synced ? 1 : 0 } },
    }),
    'POST /api/repos/1/issues/sync': async (route) => {
      await pending.promise;
      synced = true;
      await route.fulfill({ json: { status: 'ok', fetched: 1 } });
    },
    'GET /api/repos/1/onboarding-tasks': (route, url) => route.fulfill({ json: {
      tasks: synced ? [{
        ...issue,
        guide: url.searchParams.get('explain') === 'true' ? {
          what_to_do: 'Describe the exported function.',
          where_to_start: 'Open src/app.js.',
          done_when: 'The entry point has a short example.',
        } : null,
      }] : [],
    } }),
  });
  try {
    await page.goto('/onboarding/1');
    await page.getByRole('button', { name: 'Check GitHub for new tasks' }).click();
    await expect(page.getByRole('button', { name: 'Checking GitHub…' })).toBeDisabled();
    pending.resolve();
    await expect(page.getByText('1 issues fetched')).toBeVisible();
    await page.getByRole('group', { name: 'Filter tasks by source' }).getByRole('button', { name: 'GitHub issues' }).click();
    await expect(page.getByText(issue.title)).toBeVisible();
    await expect(page.getByText(task.title)).toBeHidden();
    await page.getByRole('button', { name: 'Expand task details' }).click();
    await page.getByRole('button', { name: 'Write a short guide for these issues' }).click();
    await expect(page.getByText(/Describe the exported function/)).toBeVisible();
  } finally {
    pending.resolve();
  }
});

test('History filters whole repo, folder, and file and can retry a failed request', async ({ page }) => {
  const requests = [];
  let fileAvailable = false;
  const history = (message) => ({
    sample_size: message ? 1 : 0, contributors: [],
    commits: message ? [{ sha: 'abc123', short_sha: 'abc123', message, author: { name: 'GUI Tester' }, date: '2026-02-01' }] : [],
  });
  await mockApi(page, {
    'GET /api/repos/1/history': (route, url) => {
      const scope = url.searchParams.get('path') || '';
      requests.push(scope);
      if (scope === 'src') return route.fulfill({ json: history() });
      if (scope === 'src/app.js' && !fileAvailable) return fail(route, 502, 'Git history temporarily unavailable.');
      return route.fulfill({ json: history(scope ? 'Edit the app file' : 'Set up the workbench') });
    },
  });
  await page.goto('/history/1');
  await expect(page.getByText('Set up the workbench')).toBeVisible();
  const scope = page.getByLabel('Explore history for');
  await scope.selectOption('src');
  await expect(page.getByText('No commits were found for this selection.').first()).toBeVisible();
  await scope.selectOption('src/app.js');
  const error = page.getByRole('alert');
  await expect(error).toContainText('Git history temporarily unavailable.');
  fileAvailable = true;
  await error.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Edit the app file')).toBeVisible();
  await expect(scope).toHaveValue('src/app.js');
  expect(requests).toEqual(expect.arrayContaining(['', 'src']));
  expect(requests.slice(-2)).toEqual(['src/app.js', 'src/app.js']);
});

test('History scrolls a bounded commit page and loads changed files on demand', async ({ page }) => {
  const params = [];
  let detailRequests = 0;
  const commits = Array.from({ length: 15 }, (_, i) => ({
    sha: `sha${i}`, short_sha: `sha${i}`, message: `Recent commit ${i}`, author: { name: 'GUI Tester' }, date: '2026-02-01',
  }));
  await mockApi(page, {
    'GET /api/repos/1/history': (route, url) => {
      params.push(Object.fromEntries(url.searchParams));
      const older = url.searchParams.get('page') === '2';
      const rows = older ? [{ ...commits[0], sha: 'older', message: 'Older commit' }] : commits;
      return route.fulfill({ json: { commits: rows, contributors: [], sample_size: rows.length, has_more: !older } });
    },
    'GET /api/repos/1/history/commits/sha0/files': (route) => {
      detailRequests++;
      return route.fulfill({ json: { changed_files: [{ path: 'src/app.js', status: 'modified' }] } });
    },
  });
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto('/history/1');
  const timeline = page.getByRole('region', { name: 'Recent changes' });
  await expect(timeline.getByRole('listitem')).toHaveCount(15);
  expect(params.at(-1)).toMatchObject({ limit: '15', include_files: 'false' });
  expect(await timeline.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
  expect(detailRequests).toBe(0);
  await timeline.getByRole('button', { name: 'Show changed files' }).first().click();
  await expect(timeline.getByLabel('Files changed in this commit')).toContainText('src/app.js');
  expect(detailRequests).toBe(1);
  await page.getByRole('button', { name: 'Older commits' }).click();
  await expect(timeline.getByRole('listitem')).toHaveCount(1);
  await expect(timeline).toContainText('Older commit');
  expect(params.at(-1)).toMatchObject({ page: '2', limit: '15', include_files: 'false' });
  await page.getByLabel('Explore history for').selectOption('src');
  await expect(timeline.getByRole('listitem')).toHaveCount(15);
  expect(params.at(-1)).toMatchObject({ path: 'src' });
  expect(params.at(-1).page).toBeUndefined();
});

test('repository confirmation traps keyboard focus, restores it on Escape, and only deletes on confirmed success', async ({ page }) => {
  const pending = deferred();
  let deletes = 0;
  await mockApi(page, {
    'DELETE /api/repos/1': async (route) => {
      if (++deletes === 1) {
        await pending.promise;
        await fail(route, 409, 'Repository is still indexing.');
      } else {
        await route.fulfill({ status: 204 });
      }
    },
  });
  try {
    await page.goto('/settings');
    const remove = page.getByRole('button', { name: 'Remove', exact: true });
    await remove.press('Enter');
    const dialog = page.getByRole('alertdialog', { name: 'Delete Repository and Indexed Data?' });
    const cancel = dialog.getByRole('button', { name: 'Cancel' });
    const confirm = dialog.getByRole('button', { name: 'Delete' });
    await expect(dialog).toHaveAccessibleDescription(/example\/workbench/);
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(confirm).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(remove).toBeFocused();
    expect(deletes).toBe(0);

    await remove.click();
    await confirm.click();
    await expect(dialog).toHaveAttribute('aria-busy', 'true');
    await expect(confirm).toBeDisabled();
    await page.keyboard.press('Escape');
    await page.locator('.cv-dialog-overlay').click({ position: { x: 8, y: 8 } });
    await expect(dialog).toBeVisible();
    pending.resolve();
    await expect(page.getByRole('alert')).toContainText('Repository is still indexing.');
    await expect(remove).toBeVisible();
    await remove.click();
    await confirm.click();
    await expect(page.getByText('No repositories connected.')).toBeVisible();
    expect(deletes).toBe(2);
  } finally {
    pending.resolve();
  }
});

test('GitHub disconnect and sign-out have distinct confirmation and session outcomes', async ({ page }) => {
  let connected = true;
  let disconnects = 0;
  let signOuts = 0;
  await mockApi(page, {
    'GET /api/auth/me': (route) => route.fulfill({ json: { ...user, github_connected: connected } }),
    'POST /api/auth/github/disconnect': (route) => {
      disconnects++;
      connected = false;
      return route.fulfill({ json: { disconnected: true } });
    },
    'POST /api/auth/logout': (route) => {
      signOuts++;
      return route.fulfill({ json: { ok: true } });
    },
  });
  await page.goto('/settings');
  const disconnect = page.getByRole('button', { name: 'Disconnect GitHub access' });
  const dialog = page.getByRole('alertdialog', { name: 'Disconnect GitHub Access?' });
  await disconnect.click();
  await expect(dialog).toHaveAccessibleDescription(/stay signed in/);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(disconnects).toBe(0);
  await disconnect.click();
  await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(page.getByText('GitHub not connected')).toBeVisible();
  await expect(page).toHaveURL('/settings');
  expect(disconnects).toBe(1);

  await page.getByRole('button', { name: 'Sign Out of Codeverse' }).click();
  const logout = page.getByRole('alertdialog', { name: 'Sign Out of CODEVERSE' });
  await logout.getByRole('button', { name: 'Cancel' }).click();
  expect(signOuts).toBe(0);
  await page.getByRole('button', { name: 'Sign Out of Codeverse' }).click();
  await logout.getByRole('button', { name: 'Log Out', exact: true }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { name: 'Welcome to CODEVERSE' })).toBeVisible();
  expect(signOuts).toBe(1);
});

test('narrow Settings keeps destructive controls reachable and its dialog inside the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await mockApi(page, { 'GET /api/repos': [repo] });
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  const bounds = await dialog.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
});

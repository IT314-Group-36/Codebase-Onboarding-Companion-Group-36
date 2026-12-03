import { expect, test } from '@playwright/test';
import { fail, mockApi, task } from './fixtures';

const issueRow = (number, extra = {}) => ({
  number, title: `Issue ${number} needs docs`, url: `https://github.com/example/workbench/issues/${number}`,
  labels: ['good first issue'], difficulty: 'easy', beginner_friendly: true, comments: 0, summary: '',
  in_todo: false, task_key: null, status: null, ...extra,
});
const issueTask = (number) => ({
  ...task, key: `issue-${number}`, source: 'issue', number, title: `Issue ${number} needs docs`, url: `https://github.com/example/workbench/issues/${number}`,
});

test('AI task generation retains the description after a quota failure', async ({ page }) => {
  const description = 'I want to learn the request path.';
  const generated = { ...task, key: 'gen-1', source: 'generated', title: 'Trace the request path' };
  let attempts = 0;
  await mockApi(page, {
    'GET /api/repos/1/tasks': (route) => route.fulfill({ json: { tasks: attempts === 2 ? [task, generated] : [task] } }),
    'POST /api/repos/1/tasks/generate': (route) => {
      expect(route.request().postDataJSON()).toEqual({ description });
      return ++attempts === 1
        ? fail(route, 429, 'The AI service is out of quota.')
        : route.fulfill({ json: { tasks: [generated] } });
    },
  });
  await page.goto('/onboarding/1');
  await page.getByRole('button', { name: 'Generate More Tasks' }).click();
  const form = page.getByRole('form', { name: 'Generate AI tasks' });
  const draft = form.getByRole('textbox');
  await draft.fill(description);
  await form.getByRole('button', { name: 'Generate 3 tasks' }).click();
  await expect(form.getByRole('alert')).toContainText('out of quota');
  await expect(draft).toHaveValue(description);
  await form.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: generated.title })).toBeVisible();
  expect(attempts).toBe(2);
});

test('AI, manual and issue tasks share one All Tasks list and any task can be removed', async ({ page }) => {
  const generated = { ...task, key: 'gen-1', source: 'generated', title: 'Trace the request path' };
  let list = [task, generated, issueTask(4)];
  const deleted = [];
  page.on('dialog', (dialog) => dialog.accept());
  await mockApi(page, {
    'GET /api/repos/1/tasks': (route) => route.fulfill({ json: { tasks: list, sync: { status: 'ok', fetched: 1 } } }),
    'GET /api/repos/1/issues': (route) => route.fulfill({ json: { issues: [issueRow(4, { in_todo: true, task_key: 'issue-4' })] } }),
    'DELETE /api/repos/1/tasks/gen-1': (route) => { deleted.push('gen-1'); list = list.filter((t) => t.key !== 'gen-1'); return route.fulfill({ status: 204, body: '' }); },
    'DELETE /api/repos/1/tasks/issue-4': (route) => { deleted.push('issue-4'); list = list.filter((t) => t.key !== 'issue-4'); return route.fulfill({ status: 204, body: '' }); },
  });
  await page.goto('/onboarding/1');
  await expect(page.getByRole('heading', { name: 'All Tasks' })).toBeVisible();
  for (const title of [task.title, 'Trace the request path']) await expect(page.getByRole('heading', { name: title, level: 2 })).toBeVisible();
  await expect(page.getByText('GitHub issue #4').first()).toBeVisible();

  await page.getByRole('button', { name: 'Remove task: Trace the request path' }).click();
  await expect(page.getByRole('heading', { name: 'Trace the request path', level: 2 })).toBeHidden();
  await page.getByRole('button', { name: 'Remove task: Issue 4 needs docs' }).click();
  await expect(page.getByRole('button', { name: 'Remove task: Issue 4 needs docs' })).toBeHidden();
  expect(deleted).toEqual(['gen-1', 'issue-4']);
  await expect(page.getByRole('heading', { name: task.title, level: 2 })).toBeVisible();
});

test('synced issues are listed apart and can be added to and removed from the to-do list', async ({ page }) => {
  let issues = [issueRow(4), issueRow(5), issueRow(6, { in_todo: true, task_key: 'issue-6' })];
  const calls = [];
  await mockApi(page, {
    'GET /api/repos/1/tasks': (route) => route.fulfill({
      json: { tasks: [task, ...issues.filter((i) => i.in_todo).map((i) => issueTask(i.number))], sync: { status: 'ok', fetched: 3 } },
    }),
    'GET /api/repos/1/issues': (route) => route.fulfill({ json: { issues } }),
    'POST /api/repos/1/issues/todo': (route) => {
      const body = route.request().postDataJSON();
      calls.push(body);
      issues = issues.map((i) => (body.numbers.includes(i.number) ? { ...i, in_todo: body.action === 'add' } : i));
      return route.fulfill({ json: body.action === 'add' ? { tasks: body.numbers.map(issueTask), missing: [] } : { removed: body.numbers.map((n) => `issue-${n}`) } });
    },
  });
  await page.goto('/onboarding/1');
  const panel = page.getByRole('region', { name: 'Synced GitHub issues' });
  await expect(panel.getByText('3 synced · 1 on your to-do list')).toBeVisible();
  // not in the task list until added
  await expect(page.getByRole('heading', { name: 'Issue 4 needs docs', level: 2 })).toBeHidden();

  await panel.getByLabel('Select issue #4: Issue 4 needs docs').check();
  await panel.getByLabel('Select issue #5: Issue 5 needs docs').check();
  await panel.getByRole('button', { name: /Add selected to to-do \(2\)/ }).click();
  await expect(page.getByRole('heading', { name: 'Issue 4 needs docs', level: 2 })).toBeVisible();
  await expect(panel.getByText('3 synced · 3 on your to-do list')).toBeVisible();

  await panel.getByRole('button', { name: 'Remove from to-do: issue #5' }).click();
  await expect(page.getByRole('heading', { name: 'Issue 5 needs docs', level: 2 })).toBeHidden();
  await expect(panel.getByText('Issue 5 needs docs')).toBeVisible(); // the issue itself is still listed
  expect(calls).toEqual([{ numbers: [4, 5], action: 'add' }, { numbers: [5], action: 'remove' }]);
});

test('a failed add leaves the selection and shows the error', async ({ page }) => {
  await mockApi(page, {
    'GET /api/repos/1/issues': (route) => route.fulfill({ json: { issues: [issueRow(4)] } }),
    'POST /api/repos/1/issues/todo': (route) => fail(route, 500, 'Could not update the list.'),
  });
  await page.goto('/onboarding/1');
  const panel = page.getByRole('region', { name: 'Synced GitHub issues' });
  await panel.getByLabel('Select issue #4: Issue 4 needs docs').check();
  await panel.getByRole('button', { name: /Add selected to to-do/ }).click();
  await expect(page.getByRole('alert')).toContainText('Could not update the list.');
  await expect(panel.getByLabel('Select issue #4: Issue 4 needs docs')).toBeChecked();
});

test('a manual task can be saved without files, or with several chosen from a searchable folder list', async ({ page }) => {
  const posted = [];
  await mockApi(page, {
    'POST /api/repos/1/tasks': (route) => { posted.push(route.request().postDataJSON()); return route.fulfill({ status: 201, json: { ...task, key: 'manual-9' } }); },
  });
  await page.goto('/onboarding/1');

  const fill = async (title) => {
    await page.getByRole('button', { name: 'Add Task', exact: true }).click();
    await page.getByLabel('Title').fill(title);
    await page.getByLabel('Description').fill('Describe what to do');
  };

  await fill('Plan the next release');                       // no files at all
  await page.getByRole('button', { name: 'Save Task' }).click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0].related_files).toEqual([]);
  await expect(page.getByRole('button', { name: 'Save Task' })).toBeHidden();   // form closed after saving

  await fill('Tidy the helper modules');
  await page.getByRole('button', { name: 'Related files (optional)' }).click();
  const picker = page.getByRole('group', { name: 'Repository files' });
  await expect(picker.getByLabel('Select all files in src')).toBeVisible();      // folders first, collapsed
  await expect(picker.getByLabel('src/app.js')).toBeHidden();
  await picker.getByRole('button', { name: 'Expand folder src' }).click();
  await picker.getByLabel('src/app.js').check();
  await picker.getByLabel('Search files').fill('format');                         // search spans every folder
  await expect(picker.getByLabel('src/app.js')).toBeHidden();
  await picker.getByLabel('lib/format.js').check();
  await picker.getByLabel('Search files').fill('');
  await picker.getByLabel('Select all files in src').check();                     // folder checkbox picks all below it
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Related files (optional)' })).toContainText('3 files selected');
  await page.getByRole('button', { name: 'Remove src/helpers.js' }).click();
  await page.getByRole('button', { name: 'Save Task' }).click();
  await expect.poll(() => posted.length).toBe(2);
  expect(posted[1].related_files).toEqual(['src/app.js', 'lib/format.js']);
});

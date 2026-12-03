import { expect, test } from '@playwright/test';
import { deferred, fail, mockApi, repo } from './fixtures';

async function expectViewportCenter(locator) {
  await expect(locator).toBeVisible();
  await expect.poll(() => locator.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return Math.max(Math.abs(x + width / 2 - innerWidth / 2), Math.abs(y + height / 2 - innerHeight / 2));
  })).toBeLessThanOrEqual(2);
}

test('protected deep link waits for the session and sign-in waits for configuration', async ({ page }) => {
  const session = deferred();
  const configuration = deferred();
  await mockApi(page, {
    'GET /api/auth/me': async (route) => {
      await session.promise;
      await fail(route, 401, 'Not signed in');
    },
    'GET /api/auth/config': async (route) => {
      await configuration.promise;
      await route.fulfill({ json: { github_login_enabled: false } });
    },
  });
  try {
    await page.goto('/explorer/1?file=src%2Fapp.js');
    await expect(page.getByText('Checking your session...')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Breadcrumbs' })).toHaveCount(0);
    session.resolve();
    await expect(page).toHaveURL('/');
    const signIn = page.getByRole('button', { name: 'Continue with GitHub' });
    await expect(signIn).toBeDisabled();
    configuration.resolve();
    await expect(page.getByRole('alert')).toContainText('Sign-in is not available yet');
    await expect(signIn).toBeDisabled();
  } finally {
    session.resolve();
    configuration.resolve();
  }
});

test('an expired API session returns the user to sign-in', async ({ page }) => {
  let expired = false;
  await mockApi(page, {
    'GET /api/repos': (route) => expired
      ? fail(route, 401, 'Session expired') : route.fulfill({ json: [repo] }),
  });
  await page.goto('/dashboard');
  await expect(page.getByRole('region', { name: 'Your project' })).toBeVisible();
  expired = true;
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeEnabled();
  await expect(page.getByRole('navigation', { name: 'Breadcrumbs' })).toHaveCount(0);
});

test('a sleeping backend preserves the protected route until readiness and session recover', async ({ page }) => {
  const ready = deferred();
  let sessionAttempts = 0;
  await mockApi(page, {
    'GET /api/auth/me': (route) => ++sessionAttempts === 1
      ? fail(route, 504, 'Gateway timeout')
      : route.fulfill({ json: { id: 1, login: 'tester' } }),
    'GET /api/ready': async (route) => {
      await ready.promise;
      await route.fulfill({ json: { status: 'ready' } });
    },
  });
  try {
    await page.goto('/explorer/1?file=src%2Fapp.js');
    const notice = page.getByRole('status');
    await expect(notice).toContainText('Starting the backend');
    await expectViewportCenter(notice);
    await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toHaveCount(0);
    expect(sessionAttempts).toBe(1);
    ready.resolve();
    await expect(page).toHaveURL(/\/explorer\/1\?file=/);
    await expect(page.locator('.cv-code-head__path')).toHaveText('src/app.js');
  } finally {
    ready.resolve();
  }
});

test('an idle tab waits for the backend before dispatching its next request', async ({ page }) => {
  const ready = deferred();
  let loads = 0;
  await page.clock.setFixedTime(new Date('2026-01-01T00:00:00Z'));
  await mockApi(page, {
    'GET /api/repos': (route) => {
      loads += 1;
      return route.fulfill({ json: [repo] });
    },
    'GET /api/ready': async (route) => {
      await ready.promise;
      await route.fulfill({ json: { status: 'ready' } });
    },
  });
  try {
    await page.goto('/dashboard');
    await expect(page.getByRole('region', { name: 'Your project' })).toBeVisible();
    const initialLoads = loads;
    await page.clock.setFixedTime(new Date('2026-01-01T00:16:00Z'));
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    const notice = page.getByRole('status').filter({ hasText: 'Starting the backend' });
    await expect(notice).toBeVisible();
    expect(loads).toBe(initialLoads);
    ready.resolve();
    await expect.poll(() => loads).toBe(initialLoads + 1);
    await expect(notice).toHaveCount(0);
  } finally {
    ready.resolve();
  }
});

test('the OAuth callback distinguishes an error from a completed sign-in', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const session = deferred();
  let signedIn = false;
  await mockApi(page, {
    'GET /api/auth/me': async (route) => {
      if (!signedIn) return fail(route, 401, 'Not signed in');
      await session.promise;
      return route.fulfill({ json: { id: 1, login: 'tester' } });
    },
  });
  try {
    await page.goto('/auth/callback?error=access_denied');
    await expect(page.getByRole('heading', { name: 'Sign-in Failed' })).toBeVisible();
    await expectViewportCenter(page.locator('.cv-auth-callback'));
    await page.getByRole('link', { name: 'Return to Sign In' }).click();
    await expect(page).toHaveURL('/');
    signedIn = true;
    await page.goto('/auth/callback');
    await expect(page.getByText('Finishing sign-in with GitHub...')).toBeVisible();
    await expectViewportCenter(page.locator('.cv-auth-callback'));
    await expect(page.locator('.cv-loading__spinner')).toHaveCSS('border-top-style', 'solid');
    session.resolve();
    await expectViewportCenter(page.locator('.cv-auth-callback').filter({ hasText: 'Signed in' }));
    await expect(page).toHaveURL('/dashboard');
  } finally {
    session.resolve();
  }
});

test('backend connection error is centered and the mobile sign-in action starts in view', async ({ page }) => {
  let available = false;
  await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }));
  await mockApi(page, {
    'GET /api/auth/me': (route) => available ? fail(route, 401, 'Signed out') : fail(route, 504, 'Unavailable'),
  });
  await page.setViewportSize({ width: 390, height: 720 });
  await page.goto('/');
  await expectViewportCenter(page.getByRole('alert'));
  available = true;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeInViewport({ ratio: 1 });
});

test('repo picker filters, paginates, and keeps the selected private repo', async ({ page }) => {
  const privateRepo = { full_name: 'example/PrivateProject', url: 'https://github.com/example/PrivateProject', private: true };
  const publicRepo = { full_name: 'example/public', url: 'https://github.com/example/public' };
  await mockApi(page, {
    'GET /api/github/repos': (route, url) => {
      const second = url.searchParams.get('page') === '2';
      return route.fulfill({ json: { repos: [second ? publicRepo : privateRepo], page: second ? 2 : 1, has_more: !second } });
    },
  });
  await page.goto('/connect');
  const filter = page.getByPlaceholder('Filter loaded repositories...');
  const option = page.getByRole('option', { name: /example\/PrivateProject/i });
  await filter.fill('PRIVATEPROJECT');
  await expect(option).toContainText('Private');
  await option.click();
  await expect(option).toHaveAttribute('aria-selected', 'true');
  await filter.clear();
  await page.getByRole('button', { name: 'Load more repositories' }).click();
  await expect(page.getByRole('option', { name: /example\/public/i })).toBeVisible();
  await expect(option).toHaveAttribute('aria-selected', 'true');
});

test('the repository picker scrolls with the page and keeps Connect in reach', async ({ page }) => {
  const repos = Array.from({ length: 24 }, (_, i) => ({
    full_name: `example/repo-${i}`, url: `https://github.com/example/repo-${i}`,
  }));
  await mockApi(page, { 'GET /api/github/repos': { repos } });
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto('/connect');
  const picker = page.getByRole('listbox', { name: 'Your GitHub repositories' });
  await expect(picker.getByRole('option')).toHaveCount(repos.length);
  const connect = page.getByRole('button', { name: 'Connect & analyze' });
  await expect(connect).toBeInViewport({ ratio: 1 });
  expect(await picker.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await page.evaluate(() => window.scrollTo(0, 500));
  await expect(connect).toBeInViewport({ ratio: 1 });
});

test('pasted URLs are validated before registration and optional tokens are masked', async ({ page }) => {
  let submitted = 0;
  await mockApi(page, {
    'POST /api/repos': (route) => {
      submitted++;
      expect(route.request().postDataJSON()).toMatchObject({ url: repo.url, access_token: null });
      return route.fulfill({ status: 202, json: repo });
    },
  });
  await page.goto('/connect');
  await page.getByRole('tab', { name: 'Paste a URL' }).click();
  const url = page.getByLabel(/Repository URL/);
  const connect = page.getByRole('button', { name: 'Connect & analyze' });
  await connect.click();
  await expect(page.getByText('Choose a repository or enter its URL.')).toBeVisible();
  await url.fill('https://example.com/example/workbench');
  await connect.click();
  await expect(page.getByText(/Use the form https:\/\/github.com/)).toBeVisible();
  expect(submitted).toBe(0);
  await page.getByRole('button', { name: /Use a personal access token/ }).click();
  await expect(page.getByLabel('GitHub personal access token')).toHaveAttribute('type', 'password');
  await url.fill(repo.url);
  await connect.click();
  await expect(page.getByRole('heading', { name: 'Repository Connected' })).toBeVisible();
  expect(submitted).toBe(1);
});

test('Connect polls indexing, shows a failure, and recovers through Retry Indexing', async ({ page }) => {
  const queued = { ...repo, id: 2, status: 'queued' };
  let detail = { ...queued, status: 'indexing', stage: 'analyzing' };
  let retries = 0;
  await mockApi(page, {
    'POST /api/repos': (route) => route.fulfill({ status: 202, json: queued }),
    'GET /api/repos/2': (route) => route.fulfill({ json: detail }),
    'POST /api/repos/2/reindex': (route) => {
      retries++;
      detail = { ...queued, status: 'ready' };
      return route.fulfill({ status: 202, json: queued });
    },
  });
  await page.goto('/connect');
  await page.getByRole('tab', { name: 'Paste a URL' }).click();
  await page.getByLabel(/Repository URL/).fill(repo.url);
  await page.getByRole('button', { name: 'Connect & analyze' }).click();
  await expect(page.getByRole('heading', { name: 'Downloading your project' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Reading the code and finding how files connect' })).toBeVisible();
  detail = { ...queued, status: 'failed', error: 'The indexing job timed out.' };
  await page.getByRole('button', { name: 'Retry Indexing' }).click();
  await expect(page.getByRole('heading', { name: 'Repository Connected' })).toBeVisible();
  await page.getByRole('button', { name: 'Repository Overview' }).click();
  await expect(page).toHaveURL('/repository/2');
  expect(retries).toBe(1);
});

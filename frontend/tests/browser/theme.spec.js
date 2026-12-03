import { expect, test } from '@playwright/test';

const repo = {
  id: 1,
  url: 'https://github.com/example/theme-sample',
  status: 'ready',
  branch: 'main',
  summary: { description: 'Example app', key_files: ['app.js'] },
};
const queuedRepo = { ...repo, id: 2, url: 'https://github.com/example/queued', status: 'queued' };

test.beforeEach(async ({ page }) => {
  const data = {
    '/api/auth/me': { id: 1, login: 'tester', name: 'Theme Tester', github_connected: true },
    '/api/repos': [repo, queuedRepo],
    '/api/repos/1': repo,
    '/api/repos/2': queuedRepo,
    '/api/repos/1/files': [{ path: 'app.js', language: 'javascript' }],
    '/api/repos/1/files/app.js': { path: 'app.js', language: 'javascript' },
    '/api/repos/1/source/app.js': { content: '// Sample comment\nfunction demo() { return 1; }\n' },
    '/api/repos/1/map': {
      entry_points: [{ path: 'app.js' }],
      modules: [{ path: 'app.js' }],
      graph: { nodes: [{ id: 'app.js', name: 'App', path: 'app.js' }], edges: [] },
    },
    '/api/repos/1/history': {
      sample_size: 3,
      contributors: [{ name: 'Theme Tester', commits: 3, share: 100 }],
      commits: [
        { sha: 'abc123', short_sha: 'abc123', message: 'Set up the app', author: { name: 'Theme Tester' }, date: '2026-03-01' },
        { sha: 'def456', short_sha: 'def456', message: 'Add tests', author: { name: 'Theme Tester' }, date: '2026-03-02' },
        { sha: 'ghi789', short_sha: 'ghi789', message: 'Refine tests', author: { name: 'Theme Tester' }, date: '2026-03-02' },
      ],
    },
    '/api/repos/1/tasks': {
      tasks: ['easy', 'medium', 'hard'].map((difficulty) => ({
        key: `manual-${difficulty}`, title: `Review ${difficulty} module`, difficulty, source: 'manual', status: 'pending',
      })),
    },
    '/api/repos/1/onboarding-tasks': { tasks: [] },
    '/api/repos/1/conversations': [{ id: 1 }],
    '/api/repos/1/conversations/1/messages': [],
    '/api/github/repos': {
      repos: [{ full_name: 'example/theme-sample', name: 'theme-sample', default_branch: 'main' }],
    },
  };
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/repos' && route.request().method() === 'POST') {
      return route.fulfill({ status: 202, json: queuedRepo });
    }
    return route.fulfill(path in data ? { json: data[path] } : { status: 404, json: { detail: `Unmocked API: ${path}` } });
  });
});

async function expectInside(container, control) {
  await expect(control).toBeVisible();
  const parent = await container.boundingBox();
  const child = await control.boundingBox();
  const message = `Control should fit inside ${container}`;
  expect(child.x, message).toBeGreaterThanOrEqual(parent.x - 1);
  expect(child.x + child.width, message).toBeLessThanOrEqual(parent.x + parent.width + 1);
}

async function expectContrast(target, minimum, { foreground = 'color', surface, selection = false } = {}) {
  await expect(target).toBeVisible();
  await expect.poll(() => target.evaluate((element, { foreground, surface, selection }) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    function readColor(color) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    }
    function blend([r, g, b, a], underneath) {
      return [r, g, b].map((value, i) => (value * a + underneath[i] * (255 - a)) / 255);
    }
    function luminance(rgb) {
      return rgb.reduce((sum, component, i) => {
        const s = component / 255;
        const linear = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        return sum + linear * [0.2126, 0.7152, 0.0722][i];
      }, 0);
    }
    const layers = [];
    for (let node = surface ? element.closest(surface) : element; node; node = node.parentElement) {
      const { backgroundColor, backgroundImage } = getComputedStyle(node);
      const stops = backgroundImage.match(/(?:rgba?|color)\([^)]+\)/g);
      layers.push(readColor(stops?.at(-1) ?? backgroundColor));
    }
    const style = getComputedStyle(element, selection ? '::selection' : null);
    if (selection) layers.unshift(readColor(style.backgroundColor));
    const background = layers.reduceRight((base, color) => blend(color, base), [255, 255, 255]);
    const color = readColor(style.getPropertyValue(foreground));
    const levels = [luminance(blend(color, background)), luminance(background)].sort((a, b) => b - a);
    return (levels[0] + 0.05) / (levels[1] + 0.05);
  }, { foreground, surface, selection }), { message: `${target} contrast` }).toBeGreaterThanOrEqual(minimum);
}

for (const width of [320, 390]) {
  test(`repository, Q&A, and map controls fit a ${width}px viewport`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/repository/1');
    for (const name of ['Tasks', 'Ask a question', 'Explore code']) {
      await expectInside(page.locator('.cv-ro-header'), page.getByRole('button', { name, exact: true }));
    }

    await page.getByRole('button', { name: 'Ask a question', exact: true }).click();
    await expect(page).toHaveURL('/qa/1');
    for (const name of ['New chat', 'Delete chat', 'Code Explorer', 'AI Q&A', 'Code Search']) {
      await expectInside(page.locator('.cv-qa-header'), page.getByRole('button', { name, exact: true }));
    }
    await page.getByRole('button', { name: 'Code Search' }).click();
    await expect(page.getByRole('button', { name: 'Code Search' })).toHaveAttribute('aria-pressed', 'true');

    await page.goto('/dependencies/1');
    const map = page.locator('.cv-depmap-page');
    await expectInside(map, page.getByRole('textbox', { name: 'Search for a part of the project' }));
    await expectInside(page.getByRole('banner'), page.getByRole('button', { name: 'User profile menu' }));
    await expect.poll(async () => (await page.locator('.cv-reactflow-instance').boundingBox())?.height ?? 0).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('Connect and dependency search show a keyboard focus outline', async ({ page }) => {
  await page.goto('/connect');
  const filter = page.getByPlaceholder('Filter loaded repositories...');
  await filter.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(filter).toBeFocused();
  await expect(filter).toHaveCSS('outline-style', 'solid');

  await page.goto('/dependencies/1');
  const search = page.getByRole('textbox', { name: 'Search for a part of the project' });
  await search.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(search).toBeFocused();
  await expect(search).toHaveCSS('outline-style', 'solid');
});

test('long profile and repository labels fit the shared header and repository pages', async ({ page }) => {
  const name = 'LongRepositoryName'.repeat(5);
  const branch = `feature/${'LongBranchSegment'.repeat(9)}`;
  const longRepo = { ...repo, url: `https://github.com/example/${name}`, branch };
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route(/\/api\/(?:auth\/me|repos(?:\/1)?)$/, (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = path.endsWith('/auth/me')
      ? { id: 1, login: 'tester', name: 'LongDisplayName'.repeat(5), github_connected: true }
      : path.endsWith('/repos') ? [longRepo] : longRepo;
    return route.fulfill({ json });
  });

  for (const width of [320, 1100]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/dashboard');
    await expectInside(page.locator('.cv-home-header'), page.locator('.cv-dashboard-title'));
    await expectInside(page.getByRole('banner'), page.getByRole('button', { name: 'User profile menu' }));
    await page.goto('/dependencies/1');
    await expectInside(page.locator('.cv-depmap-header'), page.locator('.cv-depmap-branch-chip'));
    await page.goto('/onboarding/1');
    await expectInside(page.locator('.cv-onboarding-header'), page.locator('.cv-onboarding-branch-chip'));
    await page.goto('/history/1');
    await expectInside(page.locator('.cv-history-header'), page.locator('.cv-history-refresh'));
    await expectInside(page.locator('.cv-history-toolbar'), page.locator('.cv-history-toolbar > span'));
    await page.goto('/settings');
    await expectInside(page.locator('.cv-settings-repo-item').first(), page.locator('.cv-settings-repo-item__branch').first());
  }
});

test('completion, status, task difficulty, and fallback initials are readable', async ({ page }) => {
  await page.goto('/dashboard');
  for (const selector of ['.cv-home-step__num.is-done', '.cv-home-chip--done', '.cv-home-project .cv-home-chip', '.cv-badge--analyzed', '.cv-topbar__avatar']) {
    await expectContrast(page.locator(selector).first(), 4.5);
  }

  await page.goto('/onboarding/1');
  for (const selector of ['.cv-onboarding-branch-chip', '.cv-onboarding-help__badge', '.cv-onboarding-diff--easy', '.cv-onboarding-diff--medium', '.cv-onboarding-diff--hard']) {
    await expectContrast(page.locator(selector), 4.5);
  }
});

test('the completed Connect step stays readable while indexing', async ({ page }) => {
  await page.goto('/connect');
  await page.getByRole('tab', { name: 'Paste a URL' }).click();
  await page.getByLabel('Repository URL', { exact: false }).fill(queuedRepo.url);
  await page.getByRole('button', { name: 'Connect & analyze' }).click();
  await expectContrast(page.locator('.cv-connect-steps__item.is-done .cv-connect-steps__num'), 4.5);
});

test('entry-point badges and commit activity remain visible on light surfaces', async ({ page }) => {
  await page.goto('/dependencies/1');
  await expectContrast(page.locator('.cv-node-card__entry-badge'), 4.5);

  await page.goto('/history/1');
  await expectContrast(page.locator('.cv-history-chart-line'), 3, { foreground: 'stroke', surface: '.cv-history-card' });
});

test('all editor palettes keep readable syntax without changing the app theme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/explorer/1?file=app.js');
  const picker = page.getByLabel('Editor theme');
  await expect(picker).toHaveValue('github-light');
  for (const theme of ['github-light', 'dark-plus', 'monokai', 'dracula']) {
    await picker.selectOption(theme);
    const editor = page.locator('.cv-explorer-code-pane');
    await expect(editor).toHaveAttribute('data-editor-theme', theme);
    for (const selector of ['.cv-token--comment', '.cv-token--keyword']) {
      await expectContrast(editor.locator(selector).first(), 4.5, { surface: '.cv-code-viewport' });
      await expectContrast(editor.locator(selector).first(), 4.5, { surface: '.cv-code-viewport', selection: true });
    }
    await expectContrast(editor.locator('.cv-code-footer-banner'), 4.5);
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
  }
});

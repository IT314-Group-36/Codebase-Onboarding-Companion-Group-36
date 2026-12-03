import { expect, test } from '@playwright/test';
import { deferred, fail, mockApi } from './fixtures';

test('Explorer opens the cited lines, navigates the tree, and keeps its editor palette', async ({ page }) => {
  await mockApi(page);
  await page.goto('/explorer/1?file=src%2Fapp.js&line=2&end=3');
  const tree = page.getByRole('tree');
  const editor = page.getByLabel('Editor theme');
  await expect(tree.getByRole('treeitem', { name: 'app.js' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.cv-source-line--citation')).toHaveCount(2);
  await expect(page.locator('#cv-source-line-2')).toContainText('const greeting');
  await editor.selectOption('dracula');

  const folder = tree.getByRole('treeitem', { name: 'src', exact: true });
  await folder.click();
  await expect(folder).toHaveAttribute('aria-expanded', 'false');
  await page.getByPlaceholder('Search files...').fill('HELPERS');
  await tree.getByRole('treeitem', { name: 'helpers.js' }).press('Enter');
  await expect(page.locator('.cv-code-syntax')).toContainText('export const helper');
  await expect(page.locator('.cv-source-line--citation')).toHaveCount(0);

  await page.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(page).toHaveURL('/repository/1');
  await page.getByRole('button', { name: 'Explore code', exact: true }).click();
  await expect(editor).toHaveValue('dracula');
});

test('Explorer shows source loading and explains when source is unavailable', async ({ page }) => {
  const pending = deferred();
  await mockApi(page, {
    'GET /api/repos/1/source/src/app.js': async (route) => {
      await pending.promise;
      await fail(route, 403, 'Source unavailable');
    },
    'POST /api/repos/1/search': (route) => route.fulfill({ json: { hits: [] } }),
  });
  try {
    await page.goto('/explorer/1?file=src%2Fapp.js');
    await expect(page.getByText('Loading source code…')).toBeVisible();
    pending.resolve();
    const error = page.getByText('Unable to load source: Source unavailable');
    await expect(error).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeDisabled();
    await page.getByRole('treeitem', { name: 'helpers.js' }).click();
    await expect(page.locator('.cv-code-syntax')).toContainText('export const helper');
    await expect(error).toHaveCount(0);
  } finally {
    pending.resolve();
  }
});

test('Explorer scrolls the code and line numbers together and keeps the gutter visible', async ({ page }) => {
  const content = Array.from({ length: 120 }, (_, i) => `const line${i} = '${'x'.repeat(220)}';`).join('\n');
  await mockApi(page, { 'GET /api/repos/1/source/src/app.js': { content } });
  await page.goto('/explorer/1?file=src%2Fapp.js&line=100');
  const viewport = page.getByRole('region', { name: 'Source code' });
  const line = page.locator('#cv-source-line-100');
  const number = line.locator('.cv-code-line-number');
  const alignment = () => line.evaluate((el) => (
    el.querySelector('.cv-source-line__text').getBoundingClientRect().y -
    el.querySelector('.cv-code-line-number').getBoundingClientRect().y
  ));
  await expect(line).toBeInViewport();
  expect(await alignment()).toBe(0);
  const before = await viewport.evaluate((el) => el.scrollTop);
  await viewport.hover();
  await page.mouse.wheel(0, 80);
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBeGreaterThan(before);
  await page.mouse.wheel(220, 0);
  await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  expect(await alignment()).toBe(0);
  expect((await number.boundingBox()).x).toBeGreaterThanOrEqual((await viewport.boundingBox()).x);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('Dependency Map expands modules, finds a match, operates the viewport, and opens the selected file', async ({ page }) => {
  await mockApi(page, {
    'GET /api/repos/1/map': {
      entry_points: [{ path: 'src/app.js' }],
      modules: [{ path: 'lib', key_files: ['lib/format.js'] }],
      graph: {
        nodes: [
          { id: 'app', name: 'Application', path: 'src/app.js' },
          { id: 'helpers', name: 'Helpers', path: 'src/helpers.js' },
          { id: 'format', name: 'Formatter', path: 'lib' },
        ],
        edges: [{ source: 'app', target: 'helpers' }, { source: 'helpers', target: 'format' }],
      },
    },
  });
  await page.goto('/dependencies/1');
  const node = page.getByRole('button', { name: /Module: Formatter/ });
  const viewport = page.locator('.react-flow__viewport');
  const camera = () => viewport.evaluate((el) => el.style.transform);
  await expect.poll(camera).not.toMatch(/^(?:|translate\(0px, 0px\) scale\(1\))$/);
  const startingCamera = await camera();
  await page.getByRole('button', { name: 'Collapse to root seeds' }).click();
  await expect(node).toHaveCount(0);
  await page.getByRole('button', { name: 'Expand all module branches' }).click();
  await expect(node).toBeVisible();
  const folder = page.getByRole('combobox', { name: 'Highlight a module group' });
  await folder.selectOption('folder:lib');
  await expect(folder).toHaveValue('folder:lib');
  await expect(page.getByRole('button', { name: /Module: Application/ })).toHaveClass(/--dimmed/);
  await page.getByRole('textbox', { name: 'Search for a part of the project' }).fill('Formatter');
  await expect(node).toHaveClass(/--search-match/);
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(page.getByRole('complementary', { name: 'Module Details Inspector' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Fit graph to viewport' }).click();
  await expect.poll(camera).not.toBe(startingCamera);
  const beforeZoom = await camera();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(camera).not.toBe(beforeZoom);
  await page.getByRole('button', { name: 'Reset camera' }).click();
  await expect.poll(camera).toBe(startingCamera);
  await page.getByRole('button', { name: 'Switch to vertical layout' }).click();
  await expect(node.locator('.react-flow__handle-top')).toHaveCount(1);
  await page.getByRole('button', { name: 'Switch to horizontal layout' }).click();
  await expect(node.locator('.react-flow__handle-left')).toHaveCount(1);
  await page.getByRole('button', { name: 'Toggle fullscreen mode' }).click();
  await expect(page.locator('.cv-depmap-page')).toHaveClass(/--fullscreen/);
  await page.keyboard.press('Escape');
  await expect(page.locator('.cv-depmap-page')).not.toHaveClass(/--fullscreen/);
  await page.getByRole('button', { name: 'Fit graph to viewport' }).click();
  await node.click();
  const inspector = page.getByRole('complementary', { name: 'Module Details Inspector' });
  await expect(inspector.getByRole('heading', { name: 'Formatter' })).toBeVisible();
  await inspector.getByRole('button', { name: 'Open in Explorer' }).click();
  await expect(page).toHaveURL(/\/explorer\/1\?file=lib%2Fformat\.js$/);
  await expect(page.locator('.cv-code-syntax')).toContainText('export const format');
});

test('Dependency Map lets the page scroll over the graph and shows mobile details in the page', async ({ page }) => {
  await mockApi(page, {
    'GET /api/repos/1/map': {
      entry_points: [{ path: 'src/app.js' }],
      graph: { nodes: [{ id: 'app', name: 'Application', path: 'src/app.js' }], edges: [] },
    },
  });
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto('/dependencies/1');
  await page.getByRole('button', { name: 'Open module details' }).click();
  const graph = page.locator('.react-flow__pane');
  await graph.hover({ position: { x: 25, y: 145 } });
  const before = await page.evaluate(() => window.scrollY);
  await page.mouse.wheel(0, 180);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
  const inspector = page.getByRole('complementary', { name: 'Module Details Inspector' });
  await expect(inspector).toHaveCSS('position', 'static');
  await expect(inspector.locator('.cv-depmap-inspector__content')).toHaveCSS('overflow-y', 'visible');
  await inspector.getByRole('button', { name: 'Close inspector' }).click();
  await page.getByRole('button', { name: 'Open module details' }).click();
  await expect(inspector.getByRole('heading', { name: 'Application' })).toBeInViewport();
});

test('Dependency Map reveals a collapsed relationship and opens the exact source file', async ({ page }) => {
  await mockApi(page, {
    'GET /api/repos/1/map': {
      graph: {
        nodes: [
          { id: 'app', name: 'Application', path: 'src/app.js' },
          { id: 'helpers', name: 'Helpers', path: 'src/helpers.js' },
          { id: 'a', name: 'Cycle A', path: 'cycle/a.js' },
          { id: 'b', name: 'Cycle B', path: 'cycle/b.js' },
        ],
        edges: [{ source: 'app', target: 'helpers' }, { source: 'a', target: 'b' }, { source: 'b', target: 'a' }],
      },
    },
  });
  await page.goto('/dependencies/1');
  const app = page.getByRole('button', { name: /Module: Application/ });
  const helpers = page.getByRole('button', { name: /Module: Helpers/ });
  await page.getByRole('button', { name: 'Collapse to root seeds' }).click();
  await expect(helpers).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Module: Cycle B/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Expand all module branches' }).click();
  await expect(page.getByRole('button', { name: /Module: Cycle B/ })).toBeVisible();
  await page.getByRole('button', { name: 'Collapse to root seeds' }).click();
  await app.press('Enter');
  const inspector = page.getByRole('complementary', { name: 'Module Details Inspector' });
  await expect(inspector.getByRole('heading', { name: 'Application' })).toBeVisible();
  await inspector.getByTitle('Select & focus helpers').click();
  await expect(helpers).toHaveAttribute('aria-pressed', 'true');
  await expect(helpers).toBeInViewport();
  await expect(inspector.getByRole('heading', { name: 'Helpers' })).toBeVisible();
  await inspector.getByRole('button', { name: 'Open in Explorer' }).click();
  await expect(page).toHaveURL(/\/explorer\/1\?file=src%2Fhelpers\.js$/);
  await expect(page.locator('.cv-code-syntax')).toContainText('export const helper');
});

test('Dependency Map gives disconnected modules room on desktop and in mobile fullscreen', async ({ page }) => {
  const names = ['Binary Search Trees', 'Dynamic Programming', 'Graphs', 'Snippets', 'Stack & Queue', 'Trees', 'Two Pointers'];
  await mockApi(page, {
    'GET /api/repos/1/map': {
      graph: { nodes: names.map((name) => ({ id: name, path: name, name })), edges: [] },
    },
  });
  await page.setViewportSize({ width: 1280, height: 670 });
  await page.goto('/dependencies/1');
  const map = page.locator('.cv-depmap-page');
  const canvas = page.locator('.cv-depmap-canvas');
  await expect(map.getByText('No links detected.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Expand all module branches' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Collapse to root seeds' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Switch to vertical layout' })).toBeDisabled();
  await expect.poll(() => canvas.evaluate((el) => el.clientHeight / el.closest('.cv-depmap-page').clientHeight))
    .toBeGreaterThan(0.7);
  for (const name of names) {
    await expect(page.getByRole('button', { name: `Module: ${name}, Layer: Directory Module`, exact: true })).toBeInViewport({ ratio: 0.95 });
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole('button', { name: 'Toggle fullscreen mode' }).click();
  await expect.poll(() => canvas.evaluate((el) => el.clientHeight)).toBeGreaterThan(480);
  await page.getByRole('textbox', { name: 'Search for a part of the project' }).fill('no-such-module');
  await expect(map.getByRole('status')).toHaveText('No matching modules');
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(map.getByRole('status')).toHaveCount(0);
});

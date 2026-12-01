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
    await expect(page.locator('.cv-code-syntax')).toContainText('Source for src/app.js could not be fetched');
    await page.getByRole('treeitem', { name: 'helpers.js' }).click();
    await expect(page.locator('.cv-code-syntax')).toContainText('export const helper');
    await expect(page.getByText(/could not be fetched from GitHub/)).toHaveCount(0);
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
  await page.getByRole('button', { name: 'Collapse to root seeds' }).click();
  await expect(node).toHaveCount(0);
  await page.getByRole('button', { name: 'Expand all module branches' }).click();
  await expect(node).toBeVisible();
  const library = page.getByRole('tab', { name: /^lib\b/ });
  await library.click();
  await expect(library).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('textbox', { name: 'Search for a part of the project' }).fill('Formatter');
  await expect(node).toHaveClass(/--search-match/);
  await page.getByRole('button', { name: 'Clear search' }).click();
  await page.getByRole('button', { name: 'Close inspector' }).click();
  await page.getByRole('button', { name: 'Fit graph to viewport' }).click();
  const viewport = page.locator('.react-flow__viewport');
  const beforeZoom = await viewport.evaluate((el) => el.style.transform);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(() => viewport.evaluate((el) => el.style.transform)).not.toBe(beforeZoom);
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
  const graph = page.locator('.react-flow__pane');
  await graph.hover({ position: { x: 25, y: 145 } });
  const before = await page.evaluate(() => window.scrollY);
  await page.mouse.wheel(0, 180);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
  const inspector = page.getByRole('complementary', { name: 'Module Details Inspector' });
  await expect(inspector).toHaveCSS('position', 'static');
  await expect(inspector.locator('.cv-depmap-inspector__content')).toHaveCSS('overflow-y', 'visible');
  await page.getByRole('button', { name: 'Open module details' }).click();
  await expect(inspector.getByRole('heading', { name: 'Application' })).toBeInViewport();
});

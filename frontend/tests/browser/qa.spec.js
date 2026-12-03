import { expect, test } from '@playwright/test';
import { fail, mockApi, stream } from './fixtures';

const questionBox = (page) => page.getByRole('textbox', { name: 'Ask a question about this codebase' });
const answerFeed = (page) => page.getByRole('log', { name: 'Conversation' });
const citation = { path: 'src/app.js', start_line: 2, end_line: 3 };

async function ask(page, question) {
  await questionBox(page).fill(question);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
}

test('Q&A follows streamed answers without interrupting readers and preserves Unicode and citations', async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize({ width: 390, height: 760 });
  // Playwright route.fulfill buffers the body. A controlled ReadableStream lets us
  // verify the UI before the first token, between chunks, and after completion.
  await page.addInitScript(() => {
    const originalFetch = window.fetch;
    const requests = [];
    let controller;
    window.guiStream = {
      requests,
      send(events, close) {
        const bytes = new TextEncoder().encode(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
        const split = bytes.findIndex((byte) => byte === 0xf0) + 1;
        if (split > 0) controller.enqueue(bytes.subarray(0, split));
        controller.enqueue(bytes.subarray(split));
        if (close) controller.close();
      },
    };
    window.fetch = (input, init) => {
      if (new URL(input, window.location.href).pathname !== '/api/repos/1/ask/stream') return originalFetch(input, init);
      requests.push(JSON.parse(init.body));
      const body = new ReadableStream({ start(streamController) { controller = streamController; } });
      return Promise.resolve(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
    };
  });
  await page.goto('/qa/1');
  const feed = answerFeed(page);
  await ask(page, 'How is the app started?');
  await expect(page.getByText('Searching the codebase…')).toBeVisible();
  const opening = 'The entry point is in the application module. 🚀 ';
  await page.evaluate((text) => window.guiStream.send([{ type: 'token', text }], false), opening);
  await expect(feed).toContainText(opening.trim());
  await expect(page.getByText('Generating answer…')).toBeVisible();
  const body = 'module '.repeat(300);
  await page.evaluate((text) => window.guiStream.send([{ type: 'token', text }], false), body);
  await expect.poll(() => feed.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const scrollFeedTo = (position) => feed.evaluate((el, position) => new Promise((resolve) => {
    el.addEventListener('scroll', () => requestAnimationFrame(() => resolve()), { once: true });
    el.scrollTop = position === 'top' ? 0 : el.scrollHeight;
  }), position);
  await scrollFeedTo('top');

  const continuation = `${'architecture '.repeat(100)}Still streaming. `;
  await page.evaluate((text) => window.guiStream.send([{ type: 'token', text }], false), continuation);
  await expect(feed).toContainText('Still streaming.');
  expect(await feed.evaluate((el) => el.scrollTop)).toBe(0);

  await scrollFeedTo('bottom');
  const tail = `${'entry point '.repeat(100)}End of entry-point explanation.`;
  const fullAnswer = opening + body + continuation + tail;
  expect(fullAnswer.length).toBeGreaterThan(4000);
  await page.evaluate(({ tail, citation }) => window.guiStream.send([
    { type: 'token', text: tail }, { type: 'sources', citations: [citation] }, { type: 'done' },
  ], true), { tail, citation });
  await expect(page.getByText(fullAnswer, { exact: true })).toBeVisible();
  expect(await feed.innerText()).toContain(fullAnswer);
  await expect(page.getByText('Generating answer…')).toBeHidden();
  await expect.poll(() => feed.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);

  await ask(page, 'Which function does that call?');
  await expect.poll(() => page.evaluate(() => window.guiStream.requests)).toEqual([
    { question: 'How is the app started?', conversation_id: 7 },
    { question: 'Which function does that call?', conversation_id: 7 },
  ]);
  await page.evaluate(() => window.guiStream.send([{ type: 'token', text: 'It calls start().' }, { type: 'done' }], true));
  await expect(answerFeed(page)).toContainText('It calls start().');
  await expect(page.getByText(fullAnswer, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'src/app.js:2-3' }).click();
  await expect(page.locator('.cv-source-line--citation')).toHaveCount(2);
});

test('an ambiguous impact question can be clarified and retried without duplicate failed turns', async ({ page }) => {
  let picked = 0;
  await mockApi(page, {
    'POST /api/repos/1/ask/stream': (route) => {
      const { symbol } = route.request().postDataJSON();
      if (!symbol) return stream(route, [{ type: 'result', payload: {
        intent: 'impact', answer: 'Which entry function do you mean?', needs_clarification: true,
        candidates: [{ uid: 'app:start', qualname: 'app.start', file_path: 'src/app.js' }],
      } }, { type: 'done' }]);
      expect(symbol).toBe('app:start');
      if (++picked === 1) return stream(route, [{ type: 'error', message: 'Index temporarily unavailable.' }]);
      return stream(route, [{ type: 'token', text: 'Impact analysis recovered.' }, { type: 'done' }]);
    },
  });
  await page.goto('/qa/1');
  await ask(page, 'What breaks if I change start?');
  await page.getByRole('group', { name: 'Choose what you mean' }).getByRole('button', { name: /app\.start/ }).click();
  await expect(answerFeed(page)).toContainText('Index temporarily unavailable');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(answerFeed(page)).toContainText('Impact analysis recovered.');
  await expect(answerFeed(page).getByText('Use app.start', { exact: true })).toHaveCount(1);
  await expect(answerFeed(page)).not.toContainText('Index temporarily unavailable');
});

test('retries a failed answer restored from history in the same turn', async ({ page }) => {
  await mockApi(page, {
    'GET /api/repos/1/conversations/7/messages': [
      { id: 20, role: 'user', content: 'How does checkout work?', status: 'completed' },
      { id: 21, role: 'assistant', content: 'Provider unavailable', status: 'failed' },
    ],
    'POST /api/repos/1/ask/stream': (route) => {
      expect(route.request().postDataJSON()).toEqual({
        question: 'How does checkout work?', conversation_id: 7, retry_message_id: 21,
      });
      return stream(route, [
        { type: 'conversation', conversation_id: 7, assistant_message_id: 21 },
        { type: 'token', text: 'The provider recovered.' },
        { type: 'done' },
      ]);
    },
  });
  await page.goto('/qa/1');
  await page.getByRole('button', { name: 'Try again' }).click();
  const feed = answerFeed(page);
  await expect(feed).toContainText('The provider recovered.');
  await expect(feed.getByText('How does checkout work?', { exact: true })).toHaveCount(1);
});

test('Q&A renders Markdown and scrolls only the chat feed on a narrow viewport', async ({ page }) => {
  const sql = `SELECT '${'x'.repeat(180)}' FROM users;`;
  const text = [
    '**Example query** with `users`.',
    `\`\`\`sql\n${sql}\n\`\`\``,
    ...Array.from({ length: 25 }, (_, i) => `Paragraph ${i}: ${'word '.repeat(18)}`),
  ].join('\n\n');
  await mockApi(page, {
    'POST /api/repos/1/ask/stream': (route) => stream(route, [{ type: 'token', text }, { type: 'done' }]),
  });
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto('/qa/1');
  await ask(page, 'How can I query the users table?');
  const feed = answerFeed(page);
  await expect(feed.locator('strong')).toHaveText('Example query');
  const pre = feed.getByLabel('Code block');
  await expect(pre.locator('code.language-sql')).toHaveText(sql);
  await expect(pre.locator('.hljs-keyword').first()).toHaveText('SELECT');
  await expect.poll(() => feed.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await feed.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await pre.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.scrollingElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);
  await expect(questionBox(page)).toBeInViewport({ ratio: 1 });
});

test('Code Search is available without AI, distinguishes empty results from errors, and opens a result', async ({ page }) => {
  let failed = false;
  const hits = Array.from({ length: 8 }, (_, index) => ({
    file_path: citation.path,
    start_line: 2 + index * 10,
    end_line: 3 + index * 10,
    content: `const greeting = "${'x'.repeat(250)}";`,
  }));
  await mockApi(page, {
    'POST /api/repos/1/ask/stream': (route) => fail(route, 503, 'LLM is not configured'),
    'POST /api/repos/1/search': (route) => {
      if (route.request().postDataJSON().query === 'nothing') return route.fulfill({ json: { hits: [] } });
      if (!failed) {
        failed = true;
        return fail(route, 502, 'Search temporarily unavailable.');
      }
      return route.fulfill({ json: { hits } });
    },
  });
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto('/qa/1');
  await ask(page, 'Where is the greeting?');
  await page.getByRole('button', { name: 'Switch to Code Search' }).click();
  const searchBox = page.getByPlaceholder(/Search across all indexed code/);
  const search = page.getByRole('button', { name: 'Search', exact: true });
  await searchBox.fill('nothing');
  await expect(page.getByText(/No code chunks matched/)).toBeHidden();
  await search.click();
  await expect(page.getByText('No code chunks matched "nothing".')).toBeVisible();
  await searchBox.fill('greeting');
  await search.click();
  await expect(page.getByRole('alert')).toContainText('Search temporarily unavailable');
  await page.getByRole('button', { name: 'Try search again' }).click();
  const results = page.getByRole('region', { name: 'Code Search' });
  await expect(results.locator('pre')).toHaveCount(hits.length);
  expect(await results.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
  expect(await results.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => document.scrollingElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: /src\/app\.js lines 2-3/ }).click();
  await expect(page.locator('#cv-source-line-2')).toHaveClass(/--citation/);
});

test('Code Search explains when results use the PostgreSQL full-text fallback', async ({ page }) => {
  await mockApi(page, {
    'POST /api/repos/1/ask/stream': (route) => fail(route, 503, 'LLM is not configured'),
    'POST /api/repos/1/search': (route) => route.fulfill({ json: {
      hits: [{ file_path: citation.path, start_line: 2, end_line: 3, content: 'const greeting = "hello";' }],
      warnings: ['Semantic embeddings are unavailable; results use PostgreSQL full-text search.'],
    } }),
  });
  await page.goto('/qa/1');
  await ask(page, 'Where is the greeting?');
  await page.getByRole('button', { name: 'Switch to Code Search' }).click();
  await page.getByPlaceholder(/Search across all indexed code/).fill('greeting');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText(/results use PostgreSQL full-text search/)).toBeVisible();
});

test('New chat preserves earlier chats and delete requires explicit confirmation', async ({ page }) => {
  const deletedIds = [];
  let created = 0;
  await mockApi(page, {
    'GET /api/repos/1/conversations/7/messages': [{ id: 10, role: 'assistant', content: 'An earlier saved answer.' }],
    'POST /api/repos/1/conversations': (route) => route.fulfill({ status: 201, json: { id: 8 + created++ } }),
    'DELETE /api/repos/1/conversations/8': (route) => {
      deletedIds.push(8);
      return route.fulfill({ status: 204 });
    },
  });
  await page.goto('/qa/1');
  await expect(answerFeed(page)).toContainText('An earlier saved answer.');
  await page.getByRole('button', { name: 'New chat' }).click();
  await expect(answerFeed(page)).toContainText('Your earlier chats have not been deleted.');
  const deleteChat = page.getByRole('button', { name: 'Delete chat', exact: true });
  const dialog = page.getByRole('alertdialog', { name: 'Delete this chat?' });
  await deleteChat.click();
  await expect(dialog).toHaveAccessibleDescription(/Other chats are kept/);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(deletedIds).toEqual([]);
  await deleteChat.click();
  await dialog.getByRole('button', { name: 'Delete chat', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('alert').filter({ hasText: 'Chat and its saved messages deleted.' })).toBeVisible();
  expect(deletedIds).toEqual([8]);
  expect(created).toBe(2);
});

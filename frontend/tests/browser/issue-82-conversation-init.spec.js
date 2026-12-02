import { expect, test } from '@playwright/test';
import { deferred, mockApi, stream } from './fixtures';

const questionBox = (page) => page.getByRole('textbox', { name: 'Ask a question about this codebase' });

test('queues an early question and dispatches it after conversation initialization', async ({ page }) => {
  const conversations = deferred();
  const dispatched = [];
  await mockApi(page, {
    'GET /api/repos/1/conversations': async (route) => {
      await conversations.promise;
      return route.fulfill({ json: [{ id: 42 }] });
    },
    'GET /api/repos/1/conversations/42/messages': [],
    'POST /api/repos/1/ask/stream': (route) => {
      dispatched.push(route.request().postDataJSON());
      return stream(route, [{ type: 'token', text: 'Queued question answered.' }, { type: 'done' }]);
    },
  });

  try {
    await page.goto('/qa/1');
    const input = questionBox(page);
    await expect(input).toHaveAttribute('placeholder', 'Preparing your conversation…');
    await input.fill('Where is the entry point?');
    await input.press('Enter');
    await input.fill('What calls it?');
    await input.press('Enter');
    expect(dispatched).toHaveLength(0);

    conversations.resolve();
    await expect(page.getByRole('log', { name: 'Conversation' })).toContainText('Queued question answered.');
    await expect.poll(() => dispatched).toEqual([
      { question: 'Where is the entry point?', conversation_id: 42 },
      { question: 'What calls it?', conversation_id: 42 },
    ]);
  } finally {
    conversations.resolve();
  }
});

test('shows a toast and does not submit a queued question when initialization fails', async ({ page }) => {
  const conversations = deferred();
  const dispatched = [];
  await mockApi(page, {
    'GET /api/repos/1/conversations': async (route) => {
      await conversations.promise;
      return route.fulfill({ status: 503, json: { detail: 'Conversation service unavailable' } });
    },
    'POST /api/repos/1/ask/stream': (route) => {
      dispatched.push(route.request().postDataJSON());
      return stream(route, [{ type: 'token', text: 'Unexpected dispatch.' }, { type: 'done' }]);
    },
  });

  try {
    await page.goto('/qa/1');
    const input = questionBox(page);
    await input.fill('Do not lose this question');
    await input.press('Enter');
    conversations.resolve();

    await expect(page.getByRole('alert').filter({ hasText: 'Could not initialize this conversation' })).toBeVisible();
    expect(dispatched).toHaveLength(0);
  } finally {
    conversations.resolve();
  }
});

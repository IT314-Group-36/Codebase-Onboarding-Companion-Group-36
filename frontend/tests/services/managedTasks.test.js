/**
 * Request shapes for the Tasks helpers in api.js: AI generation with a description and the persistent checklist.
 * Every fetch is a function stub; no HTTP server or real backend is used.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../src/services/api';

let fetchStub;
beforeEach(() => {
  fetchStub = vi.fn();
  vi.stubGlobal('fetch', fetchStub);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { assign: vi.fn() } }));
});

function returns(body, status = 200) {
  fetchStub.mockResolvedValueOnce({ ok: status < 300, status, statusText: 'stubbed', json: async () => body });
}

function sent() {
  const [url, options] = fetchStub.mock.calls[0];
  return { url, method: options.method, body: options.body ? JSON.parse(options.body) : undefined };
}

describe('task list helpers (list, add, edit, delete)', () => {
  it('lists the saved tasks of a repository', async () => {
    returns({ tasks: [{ key: 'gen-1', status: 'completed' }], sync: { state: 'never' } });
    const result = await api.getManagedTasks(7);
    expect(sent()).toEqual({ url: '/api/repos/7/tasks', method: undefined, body: undefined });
    expect(result.tasks[0].status).toBe('completed');
  });

  it('creates a manual task with the entered fields', async () => {
    const data = { title: 'Write the refund runbook', description: 'Docs', difficulty: 'easy', related_files: ['README.md'] };
    returns({ key: 'manual-1', source: 'manual', ...data }, 201);
    const task = await api.addManagedTask(7, data);
    expect(sent()).toEqual({ url: '/api/repos/7/tasks', method: 'POST', body: data });
    expect(task.key).toBe('manual-1');
  });

  it('edits a task (status or manual fields) by its key and encodes the key', async () => {
    returns({ key: 'manual-1', status: 'in-progress' });
    await api.editManagedTask(7, 'manual-1', { status: 'in-progress' });
    expect(sent()).toEqual({ url: '/api/repos/7/tasks/manual-1', method: 'PATCH', body: { status: 'in-progress' } });
    fetchStub.mockClear();
    returns({ detail: 'Only manual tasks can be edited' }, 403);
    await expect(api.editManagedTask(7, 'a/b', { title: 'x' })).rejects.toMatchObject({ status: 403 });
    expect(sent().url).toBe('/api/repos/7/tasks/a%2Fb');
  });

  it('deletes a task and treats 204 No Content as success', async () => {
    returns(null, 204);
    await api.deleteManagedTask(7, 'manual-1');
    expect(sent()).toEqual({ url: '/api/repos/7/tasks/manual-1', method: 'DELETE', body: undefined });
  });

  it('removes any kind of task through the same call, including an issue task', async () => {
    returns(null, 204);
    await api.deleteManagedTask(7, 'issue-12');
    expect(sent()).toEqual({ url: '/api/repos/7/tasks/issue-12', method: 'DELETE', body: undefined });
  });

  it('creates a manual task without any related files', async () => {
    const data = { title: 'Sketch the release checklist', description: 'No files needed', difficulty: 'easy', related_files: [] };
    returns({ key: 'manual-2', source: 'manual', ...data }, 201);
    await api.addManagedTask(7, data);
    expect(sent().body.related_files).toEqual([]);
  });
});

describe('synced GitHub issues', () => {
  it('lists the synced issues with their to-do flag', async () => {
    returns({ issues: [{ number: 3, in_todo: false }], sync: { status: 'ok' } });
    const res = await api.getSyncedIssues(7);
    expect(sent()).toEqual({ url: '/api/repos/7/issues', method: undefined, body: undefined });
    expect(res.issues[0].number).toBe(3);
  });

  it('adds and removes the selected issues from the to-do list', async () => {
    returns({ tasks: [], missing: [] });
    await api.updateIssueTodo(7, [3, 5], 'add');
    expect(sent()).toEqual({ url: '/api/repos/7/issues/todo', method: 'POST', body: { numbers: [3, 5], action: 'add' } });
    fetchStub.mockClear();
    returns({ removed: ['issue-3'] });
    const res = await api.updateIssueTodo(7, [3], 'remove');
    expect(sent().body).toEqual({ numbers: [3], action: 'remove' });
    expect(res.removed).toEqual(['issue-3']);
  });
});

describe('generateManagedTasks', () => {
  it('posts the trimmed description to the generate endpoint', async () => {
    returns({ tasks: [] }, 201);
    await api.generateManagedTasks(7, '  I know Python, new to FastAPI  ');
    expect(sent()).toEqual({ url: '/api/repos/7/tasks/generate', method: 'POST',
      body: { description: 'I know Python, new to FastAPI' } });
  });

  it.each([undefined, '', '   '])('sends a null description when it is %j', async (text) => {
    returns({ tasks: [] }, 201);
    await api.generateManagedTasks(7, text);
    expect(sent().body).toEqual({ description: null });
  });

  it('returns the generated tasks and surfaces server errors', async () => {
    returns({ tasks: [{ key: 'gen-1', duration_days: 1 }] }, 201);
    expect((await api.generateManagedTasks(1, 'x')).tasks[0].key).toBe('gen-1');
    returns({ detail: 'AI suggested only tasks similar to existing history' }, 409);
    await expect(api.generateManagedTasks(1, 'x')).rejects.toMatchObject({ status: 409 });
  });
});

describe('setTaskChecklistItem', () => {
  it('patches one checklist item with its index and done flag', async () => {
    returns({ key: 'gen-abc', checklist: [{ text: 'a', done: false }, { text: 'b', done: true }] });
    const task = await api.setTaskChecklistItem(7, 'gen-abc', 1, true);
    expect(sent()).toEqual({ url: '/api/repos/7/tasks/gen-abc/checklist/1', method: 'PATCH', body: { done: true } });
    expect(task.checklist[1].done).toBe(true);
  });

  it('encodes the task key and rejects when the item is missing', async () => {
    returns({ detail: 'Checklist item not found' }, 404);
    await expect(api.setTaskChecklistItem(7, 'a/b', 9, false)).rejects.toMatchObject({ status: 404 });
    expect(sent().url).toBe('/api/repos/7/tasks/a%2Fb/checklist/9');
  });
});

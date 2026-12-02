export const user = {
  id: 1, login: 'tester', name: 'GUI Tester', github_connected: true,
};

export const repo = {
  id: 1, url: 'https://github.com/example/workbench', status: 'ready', branch: 'main',
  summary: { description: 'Sample workbench', key_files: ['src/app.js'] },
  tech_stack: { languages: ['JavaScript'] },
};

export const files = [
  { path: 'src/app.js', language: 'javascript' },
  { path: 'src/helpers.js', language: 'javascript' },
  { path: 'lib/format.js', language: 'javascript' },
];

export const source = '// Application entry\nconst greeting = "hello";\nexport function start() { return greeting; }\n';
export const task = {
  key: 'manual-1', source: 'manual', title: 'Review the workbench', summary: 'Read the entry file',
  difficulty: 'easy', status: 'pending', related_files: ['src/app.js'], checklist: [{ text: 'Read the entry', done: false }],
};

const defaultResponses = {
  'GET /api/health': { status: 'ok' },
  'GET /api/auth/me': user,
  'GET /api/auth/config': { github_login_enabled: true },
  'GET /api/repos': [repo],
  'GET /api/repos/1': repo,
  'GET /api/repos/1/files': files,
  'GET /api/repos/1/files/src/app.js': { path: 'src/app.js', language: 'javascript', symbols: [] },
  'GET /api/repos/1/files/src/helpers.js': { path: 'src/helpers.js', language: 'javascript', symbols: [] },
  'GET /api/repos/1/files/lib/format.js': { path: 'lib/format.js', language: 'javascript', symbols: [] },
  'GET /api/repos/1/source/src/app.js': { content: source },
  'GET /api/repos/1/source/src/helpers.js': { content: 'export const helper = true;\n' },
  'GET /api/repos/1/source/lib/format.js': { content: 'export const format = String;\n' },
  'GET /api/repos/1/conversations': [{ id: 7 }],
  'GET /api/repos/1/conversations/7/messages': [],
  'GET /api/repos/1/tasks': { tasks: [task] },
  'GET /api/repos/1/onboarding-tasks': { tasks: [] },
  'GET /api/repos/1/issues': { issues: [], sync: { status: 'never', fetched: 0 } },
  'GET /api/github/repos': { repos: [] },
};

/** No fixture ever passes through to a real backend, including unexpected methods. */
export async function mockApi(page, overrides = {}) {
  const responses = { ...defaultResponses, ...overrides };
  // Use the app's font fallbacks so page loads don't depend on the external font service.
  await page.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ contentType: 'text/css', body: '' }));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const key = `${request.method()} ${url.pathname}`;
    const respond = responses[key];
    if (typeof respond === 'function') await respond(route, url);
    else if (Object.hasOwn(responses, key)) await route.fulfill({ json: respond });
    else await route.fulfill({ status: 501, json: { detail: `No GUI fixture for ${key}` } });
  });
}

export function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

export const fail = (route, status, detail) => route.fulfill({ status, json: { detail } });
export const sse = (events) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
export const stream = (route, events) => route.fulfill({ contentType: 'text/event-stream', body: sse(events) });

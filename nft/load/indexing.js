import { check, sleep } from 'k6';
import { get, large, post, small } from './workload.js';
export { handleSummary } from './workload.js';

export const options = {
  summaryTrendStats: ['count', 'min', 'med', 'p(95)', 'p(99)', 'max'],
  scenarios: {
    reads: { executor: 'constant-vus', vus: 5, duration: '30s', exec: 'reads' },
    indexing: {
      executor: 'shared-iterations', vus: 1, iterations: 1, startTime: '2s', maxDuration: '120s', exec: 'index',
    },
  },
  thresholds: {
    checks: ['rate==1'],
    http_req_failed: ['rate<0.01'],
    'http_req_duration{name:liveness}': ['p(95)<100'],
    'http_req_duration{scenario:reads}': ['p(95)<500'],
  },
};

export function reads() {
  check(get('/health', 'liveness', false), { 'API stays live': (r) => r.status === 200 });
  // The large repo is reindexing, so read its stable sibling instead.
  check(get('/repos', 'list repositories'), { 'repository list returned 200': (r) => r.status === 200 });
  check(post(`/repos/${small}/search`, { query: 'component_0000', k: 3 }, 'search'), {
    'search stays available': (r) => r.status === 200 && r.json().hits.length > 0,
  });
  sleep(0.5);
}

export function index() {
  const response = post(`/repos/${large}/reindex`, {}, 'reindex');
  if (!check(response, { 'reindex accepted': (r) => r.status === 202 && r.json().status === 'queued' })) return;
  const deadline = Date.now() + 90_000;
  let state;
  do {
    const current = get(`/repos/${large}`, 'index status');
    if (!check(current, { 'index status returned 200': (r) => r.status === 200 })) return;
    state = current.json().status;
    if (state === 'ready' || state === 'failed') break;
    sleep(0.5);
  } while (Date.now() < deadline);
  check(state, { 'reindex returned to ready within 90 seconds': (value) => value === 'ready' });
}

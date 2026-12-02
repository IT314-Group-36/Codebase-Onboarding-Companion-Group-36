import { check, sleep } from 'k6';
import { get, readWorkload } from './workload.js';
export { handleSummary } from './workload.js';

export const options = {
  summaryTrendStats: ['count', 'min', 'med', 'p(95)', 'p(99)', 'max'],
  scenarios: {
    public: { executor: 'constant-vus', vus: 5, duration: '20s', exec: 'publicRead' },
    authenticated: {
      executor: 'constant-vus', vus: 25, startTime: '20s', duration: '30s',
      gracefulStop: '0s', exec: 'authenticatedRead',
    },
    recovery: { executor: 'constant-vus', vus: 1, startTime: '50s', duration: '10s', exec: 'authenticatedRead' },
  },
  thresholds: {
    checks: ['rate==1'],
    http_req_failed: ['rate<0.01'],
    'http_req_duration{scenario:public}': ['p(95)<50'],
    'http_req_duration{scenario:authenticated,name:list repositories}': ['p(95)<500'],
    'http_req_duration{scenario:authenticated,name:large file tree}': ['p(95)<500'],
    'http_req_duration{scenario:authenticated,name:large dependency map}': ['p(95)<500'],
    'http_req_duration{scenario:authenticated,name:search}': ['p(95)<500'],
    'http_reqs{scenario:authenticated}': ['count>=100'],
    'http_req_duration{scenario:recovery}': ['p(95)<500'],
  },
};

export function publicRead() {
  for (const path of ['/health', '/ready', '/auth/config']) {
    check(get(path, path, false), { [`${path} returned 200`]: (r) => r.status === 200 });
  }
  sleep(1);
}

export function authenticatedRead() {
  readWorkload();
  sleep(1);
}

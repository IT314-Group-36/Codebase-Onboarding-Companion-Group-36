import { check } from 'k6';
import http from 'k6/http';

export const api = 'http://api:8000';
export const owner = __ENV.NFT_OWNER;
export const small = Number(__ENV.NFT_SMALL_REPO);
export const large = Number(__ENV.NFT_LARGE_REPO);
if (!owner || !Number.isInteger(small) || small < 1 || !Number.isInteger(large) || large < 1) {
  throw new Error('Run through the NFT runner with indexed fixtures');
}

export function get(path, name, authenticated = true) {
  return http.get(`${api}${path}`, {
    cookies: authenticated ? { session: owner } : {},
    tags: { name },
    redirects: 0,
    timeout: '5s',
  });
}

export function post(path, body, name) {
  return http.post(`${api}${path}`, JSON.stringify(body), {
    cookies: { session: owner },
    headers: { 'Content-Type': 'application/json' },
    tags: { name },
    redirects: 0,
    timeout: '5s',
  });
}

export function readWorkload() {
  check(get('/repos', 'list repositories'), { 'repository list returned 200': (r) => r.status === 200 });
  check(get(`/repos/${large}/files`, 'large file tree'), { 'large file tree returned 200': (r) => r.status === 200 });
  check(get(`/repos/${large}/map`, 'large dependency map'), { 'large map returned 200': (r) => r.status === 200 });
  check(post(`/repos/${small}/search`, { query: 'component_0000', k: 3 }, 'search'), {
    'search returned results': (r) => r.status === 200 && r.json().hits.length > 0,
  });
}

export function handleSummary(summary) {
  return { stdout: JSON.stringify(summary, null, 2) + '\n' };
}

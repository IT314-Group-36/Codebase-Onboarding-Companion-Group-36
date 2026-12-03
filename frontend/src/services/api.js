/**
 * CODEVERSE — API Client Layer
 *
 * Connects frontend views to the FastAPI backend at /api (the Vite dev proxy, nginx or Vercel rewrites forward it).
 * Handles response normalization, robust error extraction for FastAPI Pydantic details,
 * and data adaptation.
 */

import {
  adaptRepository,
  buildFileTree,
  adaptFileDetails,
  adaptTaskPlan,
  adaptIssueSync,
  adaptUser,
} from './adapters';
import { parseGitHubUrl, isValidBranch } from '../utils/github';

const BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';

/**
 * Extracts a readable error message from a FastAPI response
 */
async function parseError(response) {
  let detailMessage = '';
  let code = null;
  try {
    const errorBody = await response.json();
    if (errorBody && errorBody.detail) {
      if (typeof errorBody.detail === 'string') {
        detailMessage = errorBody.detail;
      } else if (Array.isArray(errorBody.detail)) {
        // Pydantic validation error list
        detailMessage = errorBody.detail
          .map((err) => `${err.loc ? err.loc.join('.') + ': ' : ''}${err.msg || 'Invalid field'}`)
          .join('; ');
      } else if (typeof errorBody.detail === 'object') {
        code = errorBody.detail.code || null;
        detailMessage =
          errorBody.detail.message || JSON.stringify(errorBody.detail);
      }
    } else if (errorBody && errorBody.message) {
      detailMessage = errorBody.message;
    }
  } catch {
    // If not JSON, try text
    detailMessage = await response.text().catch(() => '');
  }

  const fallbacks = {
    401: 'Your session has expired. Please sign in with GitHub again.',
    409: 'Repository is not ready for this operation or indexing is already in progress (HTTP 409).',
    404: 'Requested resource not found (HTTP 404).',
    422: 'Invalid request payload or URL format (HTTP 422).',
    429: 'Too many requests (or a GitHub rate limit). Please wait a moment and try again.',
    503: 'The backend is temporarily unavailable. Please try again shortly.',
    502: 'The backend could not complete the request. Please try again shortly.',
  };
  const message =
    detailMessage ||
    fallbacks[response.status] ||
    `Backend request failed: ${response.status} ${response.statusText}`;

  // `status` and `code` let callers react (e.g. code "github_reauth_required" means: sign in with GitHub again)
  const error = new Error(message);
  error.status = response.status;
  error.code = code;
  const retryAfter = Number(response.headers?.get?.('Retry-After'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) error.retryAfter = retryAfter;
  return error;
}

/**
 * Core HTTP fetch wrapper
 */
export async function request(endpoint, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...options.headers,
  };

  const url = `${BASE_URL}${endpoint}`;
  await prepareBackendRequest(options.signal);

  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers,
      credentials: 'include', // send the session cookie
    });
  } catch (err) {
    if (options.signal?.aborted) throw err;
    throw new Error(
      `Unable to reach the backend server (${BASE_URL}). If it was idle it may be waking up, which can take up to a minute on free hosting: please try again shortly. (${err.message})`,
      { cause: err }
    );
  }

  if (response.status < 500 || response.headers?.get?.('content-type')?.includes('application/json')) {
    lastBackendResponse = Date.now();
  }
  if (!response.ok) {
    const error = await parseError(response);
    // Signed out (or the session expired): let the app send the user back to the login page.
    if (response.status === 401 && !endpoint.startsWith('/auth/')) {
      window.dispatchEvent(new Event('auth:expired'));
    }
    throw error;
  }

  // Handle 204 No Content
  if (response.status === 204) {
    return null;
  }

  return response.json();
}

// ============================================
// HEALTH CHECK
// ============================================
export async function checkHealth() {
  return request('/health');
}

// ============================================
// COLD START (free hosting wakes an idle backend in ~30-45 s)
// ============================================
// Wait times between attempts: 2 + 4 + 8 + 16 + 16 = 46 s, which covers a typical wake-up.
export const WAKE_RETRY_DELAYS_MS = [2000, 4000, 8000, 16000, 16000];
export const BACKEND_WAKING_CODE = 'backend_waking';

export const BACKEND_WAKE_EVENT = 'backend:waking';
// Render can spin down after 15 minutes without a request. Probe on demand in an idle tab.
const IDLE_CHECK_MS = 14 * 60_000;
let lastBackendResponse = null;
let idleReadiness = null;

function abortError() {
  const err = new Error('Request cancelled.');
  err.name = 'AbortError';
  return err;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function waitForBackendReady(signal, retryDelaysMs = WAKE_RETRY_DELAYS_MS) {
  const deadline = AbortSignal.timeout(60_000);
  const waiting = signal ? AbortSignal.any([signal, deadline]) : deadline;
  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) throw abortError();
    if (waiting.aborted || globalThis.navigator?.onLine === false) throw backendWakingError();
    try {
      const response = await fetch(`${BASE_URL}/ready`, {
        cache: 'no-store',
        signal: AbortSignal.any([waiting, AbortSignal.timeout(6_000)]),
      });
      if (response.ok && (await response.json()).status === 'ready') {
        lastBackendResponse = Date.now();
        return;
      }
    } catch {
      // Gateways can fail, return HTML, or hold the request open while the server is starting.
    }
    if (signal?.aborted) throw abortError();
    if (attempt >= retryDelaysMs.length) throw backendWakingError();
    try {
      await sleep(retryDelaysMs[attempt], waiting);
    } catch {
      if (signal?.aborted) throw abortError();
      throw backendWakingError();
    }
  }
}

async function prepareBackendRequest(signal) {
  if (signal?.aborted) throw abortError();
  if (lastBackendResponse === null || Date.now() - lastBackendResponse < IDLE_CHECK_MS) return;
  if (!idleReadiness) {
    const notice = setTimeout(() => {
      window.dispatchEvent(new CustomEvent(BACKEND_WAKE_EVENT, { detail: true }));
    }, 1200);
    idleReadiness = waitForBackendReady().finally(() => {
      clearTimeout(notice);
      idleReadiness = null;
      window.dispatchEvent(new CustomEvent(BACKEND_WAKE_EVENT, { detail: false }));
    });
  }
  await idleReadiness;
  if (signal?.aborted) throw abortError();
}

/**
 * True when the response came from the hosting gateway because the backend is not up yet:
 * 504 always, 502 only when the body is not the backend's own JSON error. The backend answers
 * its own 502 (for example a failed AI provider call) as JSON, and that one must not be retried.
 */
function isGatewayColdStart(response) {
  if (response.status === 504) return true;
  if (response.status !== 502) return false;
  const type = response.headers?.get?.('content-type') || '';
  return !type.toLowerCase().includes('application/json');
}

function backendWakingError(status) {
  const error = new Error(
    'The backend server did not wake up in time. Free hosting can take up to a minute to start: please try again shortly.'
  );
  error.status = status || 503;
  error.code = BACKEND_WAKING_CODE;
  return error;
}

/**
 * fetch() that retries the initial dispatch with exponential backoff while the backend is waking up
 * (network failure, 504, or a gateway-generated 502). It only retries before any response body has been
 * used, so a request is never repeated once the backend has started answering.
 *
 * @param {string} url
 * @param {RequestInit} init
 * @param {{
 *   onWaking?: (info: {attempt: number, maxAttempts: number, delayMs: number}) => void,
 *   signal?: AbortSignal,
 *   retryDelaysMs?: number[],
 * }} [options]
 */
export async function fetchWithWakeRetry(url, init = {}, options = {}) {
  const { onWaking, signal, retryDelaysMs = WAKE_RETRY_DELAYS_MS } = options;

  for (let attempt = 0; ; attempt += 1) {
    let response = null;
    let networkError = null;
    try {
      response = await fetch(url, { ...init, ...(signal ? { signal } : {}) });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      networkError = err;
    }

    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const retryable = networkError ? !offline : isGatewayColdStart(response);
    if (!retryable) {
      if (networkError) throw networkError;
      return response;
    }
    if (attempt >= retryDelaysMs.length) throw backendWakingError(response?.status);

    onWaking?.({ attempt: attempt + 1, maxAttempts: retryDelaysMs.length, delayMs: retryDelaysMs[attempt] });
    await sleep(retryDelaysMs[attempt], signal);
  }
}

// ============================================
// AUTHENTICATION (GitHub OAuth, session cookie)
// ============================================
// The backend signs the user in with GitHub and keeps the session in an HttpOnly cookie,
// so the frontend never sees the GitHub token.

/** Whether the backend has GitHub sign-in configured. GET /auth/config */
export async function getAuthConfig(signal) {
  return request('/auth/config', { signal });
}

/** Sends the browser to GitHub (full-page redirect). GET /auth/github/login */
export function loginWithGitHub() {
  window.location.assign(`${BASE_URL}/auth/github/login`);
}

/** POST /auth/logout: clears the session cookie. */
export async function logout() {
  await request('/auth/logout', { method: 'POST' });
  return { success: true };
}

/** The signed-in user. GET /auth/me (rejects with status 401 when signed out) */
export async function getUserProfile(signal) {
  const raw = await request('/auth/me', { signal });
  return { success: true, user: adaptUser(raw) };
}

// ============================================
// REPOSITORIES
// ============================================

/**
 * Registers a new GitHub repository for indexing
 * POST /repos -> 202 Accepted
 */
export async function connectRepository(url, branch = '', accessToken = null) {
  // Same rules as the backend: https://github.com/<owner>/<repo> only
  const parsed = parseGitHubUrl(url);
  if (!parsed) {
    return {
      success: false,
      error:
        'Invalid GitHub URL. Must be in the format: https://github.com/owner/repository',
    };
  }
  if (!isValidBranch(branch)) {
    return { success: false, error: 'Invalid branch name.' };
  }

  try {
    const rawRepo = await request('/repos', {
      method: 'POST',
      body: JSON.stringify({
        url: parsed.url,
        branch: (branch || '').trim(),
        access_token: accessToken ? accessToken.trim() : null,
      }),
    });

    const adapted = adaptRepository(rawRepo);
    return {
      success: true,
      repository: adapted,
      raw: rawRepo,
    };
  } catch (err) {
    return {
      success: false,
      error: err.message,
    };
  }
}

/**
 * Lists all registered repositories from backend
 * GET /repos
 */
export async function getRepositories() {
  const rawList = await request('/repos');
  const adapted = (rawList || []).map(adaptRepository);
  return {
    success: true,
    repositories: adapted,
    raw: rawList,
  };
}

/**
 * Fetches repository detail by ID
 * GET /repos/{repo_id}
 */
export async function getRepositoryById(repoId) {
  const numericId = parseInt(repoId, 10);
  const targetId = Number.isNaN(numericId) ? repoId : numericId;

  const rawRepo = await request(`/repos/${encodeURIComponent(targetId)}`);
  const adapted = adaptRepository(rawRepo);
  return {
    success: true,
    repository: adapted,
    raw: rawRepo,
  };
}

/**
 * Reindexes an existing repository
 * POST /repos/{repo_id}/reindex
 */
export async function reindexRepository(repoId, accessToken = null) {
  const numericId = parseInt(repoId, 10);
  const targetId = Number.isNaN(numericId) ? repoId : numericId;

  const rawRepo = await request(`/repos/${encodeURIComponent(targetId)}/reindex`, {
    method: 'POST',
    body: JSON.stringify({
      access_token: accessToken ? accessToken.trim() : null,
    }),
  });
  return {
    success: true,
    repository: adaptRepository(rawRepo),
    raw: rawRepo,
  };
}

/** Permanently removes this user's indexed repository and derived data. */
export async function disconnectRepository(repoId) {
  await request(`/repos/${encodeURIComponent(repoId)}`, { method: 'DELETE' });
  return { success: true, id: repoId };
}

/** Forget the saved GitHub credential while keeping the CODEVERSE session active. */
export async function disconnectGitHub() {
  return request('/auth/github/disconnect', { method: 'POST' });
}

// ============================================
// GITHUB (repo picker and branch list for the connect page)
// ============================================

/**
 * One page of the repositories the signed-in user can read on GitHub (public and private).
 * GET /github/repos. Rejects with error.code === 'github_reauth_required' when the GitHub sign-in must be refreshed.
 */
export async function listGitHubRepos({ page = 1, perPage = 30 } = {}) {
  const res = await request(`/github/repos?page=${page}&per_page=${perPage}`);
  return {
    repos: res.repos || [],
    page: res.page || page,
    hasMore: Boolean(res.has_more),
  };
}

/**
 * Real branches of one repository ("owner/name"). GET /github/branches
 */
export async function listGitHubBranches(fullName) {
  const res = await request(`/github/branches?repo=${encodeURIComponent(fullName)}`);
  return {
    defaultBranch: res.default_branch || null,
    branches: res.branches || [],
    truncated: Boolean(res.truncated),
  };
}

// ============================================
// EXPLORER & FILES
// ============================================

/**
 * Fetches flat file list from backend and builds hierarchical folder tree
 * GET /repos/{repo_id}/files
 */
export async function getFileTree(repoId) {
  const numericId = parseInt(repoId, 10);
  const targetId = Number.isNaN(numericId) ? repoId : numericId;

  const rawFiles = await request(`/repos/${encodeURIComponent(targetId)}/files`);
  const tree = buildFileTree(rawFiles);
  return {
    success: true,
    tree,
    files: rawFiles,
  };
}

/**
 * Fetches detailed symbols and import relationships for a single file
 * GET /repos/{repo_id}/files/{path}
 */
export async function getFileDetails(repoId, filePath, { signal } = {}) {
  const numericId = parseInt(repoId, 10);
  const targetId = Number.isNaN(numericId) ? repoId : numericId;

  // Preserve path slashes while encoding special characters
  const encodedPath = filePath
    .split('/')
    .map(encodeURIComponent)
    .join('/');

  const raw = await request(`/repos/${encodeURIComponent(targetId)}/files/${encodedPath}`, { signal });
  const details = adaptFileDetails(raw, filePath);
  return {
    success: true,
    details,
    raw,
  };
}

/**
 * Fetches the complete source file from GitHub at the exact commit that was indexed.
 * GET /repos/{repo_id}/files/{path}/content
 */
export async function getFileContent(repoId, filePath, expectedCommit) {
  try {
    const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
    const raw = await request(`/repos/${encodeURIComponent(repoId)}/source/${encodedPath}`);
    if (expectedCommit && raw.commit_sha !== expectedCommit) {
      throw new Error('The indexed source changed. Generate a new walkthrough to open the correct lines.');
    }
    return { success: true, content: raw.content || '', isPartial: false, commitSha: raw.commit_sha };
  } catch (err) {
    // An indexed excerpt cannot preserve the line positions of a pinned source link.
    if (expectedCommit) throw err;
    try {
      const hits = await searchCode(repoId, filePath, 5);
      const fileHits = (hits.hits || []).filter((h) => h.file_path === filePath);
      if (fileHits.length) {
        const code = fileHits.sort((a, b) => a.start_line - b.start_line)
          .map((h) => `// --- Lines ${h.start_line}-${h.end_line} (indexed excerpt) ---\n${h.content}`).join('\n\n');
        return { success: true, content: code, isPartial: true };
      }
    } catch {
      // The viewer displays a source limitation when neither GitHub nor the index can supply code.
    }
    return { success: true, content: `// Source for ${filePath} could not be fetched from GitHub.\n// Indexed symbols and relationships remain available in the details panel.`, isPartial: true };
  }
}

/**
 * Searches symbols by query string
 * GET /repos/{repo_id}/symbols?q={query}&limit={limit}
 */
export async function searchSymbols(repoId, query, limit = 20) {
  const numericId = parseInt(repoId, 10);
  const targetId = Number.isNaN(numericId) ? repoId : numericId;

  const symbols = await request(
    `/repos/${encodeURIComponent(targetId)}/symbols?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return {
    success: true,
    symbols: symbols || [],
  };
}

// ============================================
// PLAIN-ENGLISH EXPLANATIONS
// ============================================

/**
 * Normalizes GET /explain. `explanation` is null when the backend has no LLM key
 * (the relationship sentence and lists are still returned, they come from the import/call graphs).
 */
function adaptExplanation(raw) {
  return {
    success: true,
    kind: raw.kind,
    target: raw.target,
    name: raw.qualname || raw.path || raw.target,
    module: raw.module || null,
    relationshipSummary: raw.relationship_summary || '',
    relationships: raw.relationships || {},
    explanation: raw.explanation || null,
    source: raw.source || 'none', // 'llm' | 'cache' | 'none'
    warnings: raw.warnings || [],
    caveat: raw.caveat || '',
    raw,
  };
}

async function fetchExplanation(repoId, param, value, refresh) {
  const numericId = parseInt(repoId, 10);
  const targetId = Number.isNaN(numericId) ? repoId : numericId;
  const params = new URLSearchParams({ [param]: value });
  if (refresh) params.set('refresh', 'true');
  const raw = await request(`/repos/${encodeURIComponent(targetId)}/explain?${params.toString()}`);
  return adaptExplanation(raw);
}

/**
 * Beginner-friendly explanation of one file + "this file uses X and is used by Y"
 * GET /repos/{repo_id}/explain?file={path}
 */
export async function getFileExplanation(repoId, filePath, { refresh = false } = {}) {
  return fetchExplanation(repoId, 'file', filePath, refresh);
}

/**
 * Beginner-friendly explanation of one function/class/method + what it calls and who calls it
 * GET /repos/{repo_id}/explain?symbol={uid or name}
 */
export async function getSymbolExplanation(repoId, symbol, { refresh = false } = {}) {
  return fetchExplanation(repoId, 'symbol', symbol, refresh);
}

// ============================================
// DEPENDENCY MAP
// ============================================

/**
 * Fetches module map and module-to-module graph for React Flow visualization
 * GET /repos/{repo_id}/map
 */
export async function getDependencyGraph(repoId) {
  const numericId = parseInt(repoId, 10);
  const targetId = Number.isNaN(numericId) ? repoId : numericId;

  const rawMap = await request(`/repos/${encodeURIComponent(targetId)}/map`);
  return {
    success: true,
    projectSummary: rawMap.project_summary,
    modules: rawMap.modules || [],
    entryPoints: rawMap.entry_points || [],
    graph: rawMap.graph || { nodes: [], edges: [] },
    techStack: rawMap.tech_stack || {},
    raw: rawMap,
  };
}

// ============================================
// SEARCH & Q&A
// ============================================

/**
 * Hybrid vector + keyword search over code chunks (No LLM required)
 * POST /repos/{repo_id}/search
 */
export async function searchCode(repoId, query, k = 8) {
  const numericId = parseInt(repoId, 10);
  const targetId = Number.isNaN(numericId) ? repoId : numericId;

  const res = await request(`/repos/${encodeURIComponent(targetId)}/search`, {
    method: 'POST',
    body: JSON.stringify({ query, k }),
  });
  return {
    success: true,
    hits: res.hits || [],
    warnings: res.warnings || [],
  };
}

/**
 * Adapts a backend "impact report" (shared by /ask and /impact) to camelCase fields used by the UI.
 */
function adaptImpactReport(r) {
  if (!r) return null;
  return {
    target: r.target,
    targetInfo: r.target_info || {},
    depth: r.depth,
    totals: r.totals || { symbols: 0, files: 0, tests: 0 },
    affectedSymbols: r.affected_symbols || [],
    affectedFiles: r.affected_files || [],
    affectedTests: r.affected_tests || [],
    dependencies: r.dependencies || { calls: [], imports: [] },
    summary: r.summary || '',
  };
}
// ============================================
// CONVERSATION PERSISTENCE
// ============================================

export async function getConversations(repoId) {
  return request(`/repos/${encodeURIComponent(repoId)}/conversations`);
}

export async function createConversation(repoId, title = 'New conversation') {
  return request(`/repos/${encodeURIComponent(repoId)}/conversations`, {
    method: 'POST',
    body: JSON.stringify({ title }),
  });
}

/** Explicitly remove one owned chat and its persisted messages. */
export async function deleteConversation(repoId, conversationId) {
  return request(
    `/repos/${encodeURIComponent(repoId)}/conversations/${encodeURIComponent(conversationId)}`,
    { method: 'DELETE' }
  );
}

export async function getConversationMessages(repoId, conversationId) {
  return request(
    `/repos/${encodeURIComponent(repoId)}/conversations/${encodeURIComponent(conversationId)}/messages`
  );
}
/**
 * Grounded AI Q&A over codebase with citations.
 * "What would break if I change X?" style questions come back with intent "impact" and a structured report;
 * when the question is ambiguous the backend returns needsClarification + candidates instead of guessing.
 * Optional hints ({ symbol, file, depth }) pin the target, e.g. after the user picks a candidate.
 * POST /repos/{repo_id}/ask
 */
export async function askCodebaseQuestion(repoId, question, hints = {}) {
  const numericId = parseInt(repoId, 10);
  const targetId = Number.isNaN(numericId) ? repoId : numericId;

  const body = { question };
  if (hints.symbol) body.symbol = hints.symbol;
  if (hints.file) body.file = hints.file;
  if (hints.depth) body.depth = hints.depth;

  const res = await request(`/repos/${encodeURIComponent(targetId)}/ask`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

  const citations = res.citations || [];
  const impact = adaptImpactReport(res.impact);
  const referencedFiles = Array.from(
    new Set(citations.map((c) => c.path).concat((res.sources || []).map((s) => s.file_path)))
  ).filter(Boolean);

  return {
    success: true,
    answer: res.answer,
    intent: res.intent || 'question',
    citations,
    sources: res.sources || [],
    referencedFiles,
    impact,
    needsClarification: Boolean(res.needs_clarification),
    candidates: res.candidates || [],
    warnings: res.warnings || [],
    caveat: res.caveat || '',
    raw: res,
  };
}

/** Stream an answer using server-owned history identified by conversationId. */
export async function askCodebaseQuestionStream(
  repoId,
  question,
  hints = {},
  onEvent,
  conversationId = null,
  // { onWaking, signal, retryDelaysMs }: see fetchWithWakeRetry
  options = {}
) {
  const body = { question, conversation_id: conversationId };
  if (options.retryMessageId != null) body.retry_message_id = options.retryMessageId;
  // Only supported target hints belong in the payload, never browser history.
  for (const key of ['symbol', 'file', 'depth']) {
    if (hints?.[key] != null) body[key] = hints[key];
  }
  await prepareBackendRequest(options.signal);
  const response = await fetchWithWakeRetry(
    `${BASE_URL}/repos/${encodeURIComponent(repoId)}/ask/stream`,
    {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
    },
    options
  );
  if (!response.ok) {
    const error = await parseError(response);
    if (response.status === 401) window.dispatchEvent(new Event('auth:expired'));
    throw error;
  }
  lastBackendResponse = Date.now();
  if (!response.body) throw new Error('This browser does not support streamed responses.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      const events = buffer.split('\n\n');
      buffer = events.pop() || '';
      for (const event of events) {
        const line = event.split('\n').find((part) => part.startsWith('data: '));
        if (!line) continue;
        const payload = JSON.parse(line.slice(6));
        if (payload.type === 'error') throw new Error(payload.message);
        onEvent(payload);
        if (payload.type === 'done') return;
      }
      if (done) throw new Error('The answer stream ended early. Please try again.');
    }
  } finally {
    // Also cancel when the server emits an error instead of finishing the stream.
    if (reader.cancel) await reader.cancel().catch(() => {});
  }
}

// ============================================
// IMPACT ANALYSIS
// ============================================

/**
 * Reverse dependency blast-radius analysis via NetworkX
 * GET /repos/{repo_id}/impact?symbol={uid}&file={path}&depth={depth}&explain={explain}
 */
export async function getImpactAnalysis(repoId, { symbol, file, depth = 3, explain = false } = {}) {
  const numericId = parseInt(repoId, 10);
  const targetId = Number.isNaN(numericId) ? repoId : numericId;

  const params = new URLSearchParams();
  if (symbol) params.set('symbol', symbol);
  if (file) params.set('file', file);
  params.set('depth', String(depth));
  if (explain) params.set('explain', 'true');

  const res = await request(
    `/repos/${encodeURIComponent(targetId)}/impact?${params.toString()}`
  );
  return {
    success: true,
    target: res.target,
    depth: res.depth,
    affectedSymbols: res.affected_symbols || [],
    affectedFiles: res.affected_files || [],
    caveat: res.caveat,
    explanation: res.explanation,
    // Fields added for natural-language impact answers (absent on older backends, so always default them)
    report: adaptImpactReport(res),
    raw: res,
  };
}

// ============================================
// ONBOARDING
// ============================================

/**
 * The legacy onboarding plan: beginner-friendly GitHub issues (easiest first) with the files to open, plus orientation
 * tasks when a repository has too few suitable issues. Each task carries the signed-in user's saved status.
 * GET /repos/{repo_id}/onboarding-tasks
 */
export async function getOnboardingTasks(repoId, { limit = 5, explain = false } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (explain) params.set('explain', 'true');
  const raw = await request(`/repos/${encodeURIComponent(repoId)}/onboarding-tasks?${params.toString()}`);
  return { success: true, ...adaptTaskPlan(raw) };
}

/**
 * Saves the user's progress on one task on the server.
 * PUT /repos/{repo_id}/onboarding-tasks/{task_key}/progress   status: 'pending' | 'in-progress' | 'completed'
 */
export async function updateOnboardingTask(repoId, taskKey, status) {
  const res = await request(
    `/repos/${encodeURIComponent(repoId)}/onboarding-tasks/${encodeURIComponent(taskKey)}/progress`,
    { method: 'PUT', body: JSON.stringify({ status }) }
  );
  return { success: true, key: res.key, status: res.status };
}

/** Starts fetching the repository's beginner-friendly GitHub issues in the background. POST /repos/{id}/issues/sync */
export async function syncRepositoryIssues(repoId) {
  const raw = await request(`/repos/${encodeURIComponent(repoId)}/issues/sync`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return adaptIssueSync(raw);
}

/** Where the issue sync stands. GET /repos/{id}/issues/sync */
export async function getIssueSyncStatus(repoId) {
  return adaptIssueSync(await request(`/repos/${encodeURIComponent(repoId)}/issues/sync`));
}


/** Recent GitHub commits and contributor activity, optionally scoped to a file or folder. */
export async function getRepositoryHistory(repoId, { path = '', limit = 50, page = 1, includeFiles = true, signal } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (path) params.set('path', path);
  if (page > 1) params.set('page', String(page));
  if (!includeFiles) params.set('include_files', 'false');
  return request(`/repos/${encodeURIComponent(repoId)}/history?${params.toString()}`, { signal });
}

export async function getCommitFiles(repoId, sha) {
  return request(`/repos/${encodeURIComponent(repoId)}/history/commits/${encodeURIComponent(sha)}/files`);
}

// Persistent task inventory (independent of the legacy five-day plan).
export async function getManagedTasks(repoId) {
  return request(`/repos/${encodeURIComponent(repoId)}/tasks`);
}
/**
 * Asks the AI for 3 new tasks. `description` (optional) says what the developer wants to work on and what they know.
 * POST /repos/{repo_id}/tasks/generate   body: { description }
 */
export async function generateManagedTasks(repoId, description = '') {
  return request(`/repos/${encodeURIComponent(repoId)}/tasks/generate`, {
    method: 'POST',
    body: JSON.stringify({ description: description.trim() || null }),
  });
}
/** Ticks or unticks one checklist item of a task and returns the updated task. PATCH /repos/{id}/tasks/{key}/checklist/{index} */
export async function setTaskChecklistItem(repoId, key, index, done) {
  return request(
    `/repos/${encodeURIComponent(repoId)}/tasks/${encodeURIComponent(key)}/checklist/${encodeURIComponent(index)}`,
    { method: 'PATCH', body: JSON.stringify({ done }) }
  );
}
export async function addManagedTask(repoId, data) {
  return request(`/repos/${encodeURIComponent(repoId)}/tasks`, { method: 'POST', body: JSON.stringify(data) });
}
export async function editManagedTask(repoId, key, data) {
  return request(`/repos/${encodeURIComponent(repoId)}/tasks/${encodeURIComponent(key)}`, {
    method: 'PATCH', body: JSON.stringify(data),
  });
}
/** Removes any task (AI, manual or GitHub issue) from the list. For an issue task only the list entry goes. DELETE /repos/{id}/tasks/{key} */
export async function deleteManagedTask(repoId, key) {
  return request(`/repos/${encodeURIComponent(repoId)}/tasks/${encodeURIComponent(key)}`, { method: 'DELETE' });
}

/** The repository's synced GitHub issues, each flagged `in_todo`. GET /repos/{id}/issues */
export async function getSyncedIssues(repoId) {
  return request(`/repos/${encodeURIComponent(repoId)}/issues`);
}

/**
 * Adds issues to (action 'add') or removes them from (action 'remove') the signed-in user's to-do list.
 * The issues themselves are never deleted. POST /repos/{id}/issues/todo   body: { numbers, action }
 */
export async function updateIssueTodo(repoId, numbers, action) {
  return request(`/repos/${encodeURIComponent(repoId)}/issues/todo`, {
    method: 'POST',
    body: JSON.stringify({ numbers, action }),
  });
}

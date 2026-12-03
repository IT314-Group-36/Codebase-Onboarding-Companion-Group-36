/**
 * White-box tests for services/api.js
 *
 * Tests the internal error parsing (parseError) and core request() wrapper
 * with mocked fetch. Selected error-extraction paths include:
 *   - detail as string, array (Pydantic), object (with code)
 *   - non-JSON response body fallback to .text()
 *   - status-specific fallback messages (401, 404, 409, 422, 429, 503, 502)
 *   - auth:expired event dispatch on 401
 *   - 204 No Content handling
 *   - network error (fetch throws)
 */

import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

// No DOM, browser, or real server: inspect branches through controlled fetch results.
const mockFetch = vi.fn();

// Mock window.dispatchEvent to track auth:expired
let dispatchSpy;

// Now import the module under test
const {
  request,
  checkHealth,
  askCodebaseQuestionStream,
  fetchWithWakeRetry,
  waitForBackendReady,
  BACKEND_WAKE_EVENT,
  BACKEND_WAKING_CODE,
  connectRepository,
  searchCode,
  getImpactAnalysis,
} = await import('../../src/services/api');

function jsonResponse(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `Status ${status}`,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
    headers: new Headers(headers),
  };
}

function textResponse(status, text) {
  return {
    ok: false,
    status,
    statusText: `Status ${status}`,
    json: () => Promise.reject(new Error('not json')),
    text: () => Promise.resolve(text),
    headers: new Headers(),
  };
}

beforeEach(() => {
  mockFetch.mockReset();
  vi.stubGlobal('fetch', mockFetch);
  vi.stubGlobal('window', new EventTarget());
  dispatchSpy = vi.spyOn(window, 'dispatchEvent');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ============================================================================
// request() — success paths
// ============================================================================
describe('request — success paths', () => {
  it('returns parsed JSON for a 200 response', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(200, { status: 'ok' }));
    const result = await request('/health');
    expect(result).toEqual({ status: 'ok' });
    expect(mockFetch).toHaveBeenCalledOnce();
    // Verify credentials: 'include' is sent (session cookie)
    const callArgs = mockFetch.mock.calls[0][1];
    expect(callArgs.credentials).toBe('include');
  });

  it('returns null for 204 No Content', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 204,
      statusText: 'No Content',
      json: () => Promise.reject(new Error('no body')),
      headers: new Headers(),
    });
    const result = await request('/repos/1', { method: 'DELETE' });
    expect(result).toBeNull();
  });

  it('sends Content-Type: application/json by default', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(200, {}));
    await request('/test');
    const callArgs = mockFetch.mock.calls[0][1];
    expect(callArgs.headers['Content-Type']).toBe('application/json');
  });
});

// ============================================================================
// request() — error handling: parseError branches
// ============================================================================
describe('request — error parsing', () => {
  it('extracts detail string from error body', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(400, { detail: 'Bad input' }));
    await expect(request('/test')).rejects.toThrow('Bad input');
  });

  it('extracts Pydantic validation error array', async () => {
    const body = {
      detail: [
        { loc: ['body', 'url'], msg: 'field required' },
        { loc: ['body', 'branch'], msg: 'invalid format' },
      ],
    };
    mockFetch.mockResolvedValueOnce(jsonResponse(422, body));
    await expect(request('/test')).rejects.toThrow('body.url: field required');
  });

  it('extracts message and code from detail object', async () => {
    const body = { detail: { message: 'Token expired', code: 'github_reauth_required' } };
    mockFetch.mockResolvedValueOnce(jsonResponse(403, body));
    await expect(request('/test')).rejects.toMatchObject({
      message: 'Token expired', code: 'github_reauth_required', status: 403,
    });
  });

  it('falls back to response.text() when body is not JSON', async () => {
    mockFetch.mockResolvedValueOnce(textResponse(500, 'Internal Server Error'));
    await expect(request('/test')).rejects.toThrow('Internal Server Error');
  });

  it('uses status-specific fallback for 401 when no detail', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(401, {}));
    await expect(request('/test')).rejects.toThrow('session has expired');
  });

  it('uses status-specific fallback for 409', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(409, {}));
    await expect(request('/test')).rejects.toThrow('409');
  });

  it('uses status-specific fallback for 429', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(429, {}));
    await expect(request('/test')).rejects.toThrow('Too many requests');
  });

  it('preserves a numeric Retry-After header on 429 errors', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(429, {}, { 'Retry-After': '12' }));
    await expect(request('/test')).rejects.toMatchObject({ status: 429, retryAfter: 12 });
  });

  it('describes a 503 without AI-specific detail as a backend outage', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(503, {}));
    await expect(request('/test')).rejects.toThrow('backend is temporarily unavailable');
  });

  it('uses status-specific fallback for 502', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(502, {}));
    await expect(request('/test')).rejects.toThrow('backend could not complete the request');
  });

  it('uses generic fallback for unknown status codes', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(418, {}));
    await expect(request('/test')).rejects.toThrow('Backend request failed: 418');
  });
});

// ============================================================================
// request() — auth:expired event
// ============================================================================
describe('request — auth:expired dispatch', () => {
  it('dispatches auth:expired on 401 for non-auth endpoints', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(401, {}));
    await expect(request('/repos')).rejects.toThrow();
    expect(dispatchSpy).toHaveBeenCalledWith(expect.any(Event));
    const event = dispatchSpy.mock.calls[0][0];
    expect(event.type).toBe('auth:expired');
  });

  it('does NOT dispatch auth:expired on 401 for /auth/ endpoints', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(401, {}));
    await expect(request('/auth/me')).rejects.toThrow();
    // Should not dispatch the event for auth endpoints
    const authExpiredCalls = dispatchSpy.mock.calls.filter(
      (call) => call[0]?.type === 'auth:expired'
    );
    expect(authExpiredCalls).toHaveLength(0);
  });
});

// ============================================================================
// request() — network error
// ============================================================================
describe('request — network errors', () => {
  it('throws readable message when fetch itself rejects', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(request('/health')).rejects.toThrow('Unable to reach the backend server');
  });
});

// ============================================
// askCodebaseQuestionStream() — event parsing and hint whitelist branches
// ============================================
describe('askCodebaseQuestionStream', () => {
  function sseStreamResponse(chunks, cancel) {
    const encoder = new TextEncoder();
    let index = 0;
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      body: {
        getReader: () => ({
          cancel,
          read: () => {
            if (index < chunks.length) {
              const value = encoder.encode(chunks[index++]);
              return Promise.resolve({ value, done: false });
            }
            return Promise.resolve({ value: undefined, done: true });
          },
        }),
      },
      headers: new Headers({ 'Content-Type': 'text/event-stream' }),
    };
  }

  it('filters out unsupported keys (history) and keeps symbol/file/depth', async () => {
    mockFetch.mockResolvedValueOnce(
      sseStreamResponse(['data: {"type": "token", "content": "hi"}\n\n', 'data: {"type": "done"}\n\n'])
    );
    const onEvent = vi.fn();
    const hints = {
      symbol: 'save_order',
      file: 'shop/db.py',
      depth: 2,
      history: [{ role: 'user', content: 'prior turn' }], // MUST be discarded
      unsupportedKey: 'inject',
    };

    await askCodebaseQuestionStream(1, 'How does checkout work?', hints, onEvent, 42);

    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, options] = mockFetch.mock.calls[0];
    expect(url).toContain('/repos/1/ask/stream');
    const sentBody = JSON.parse(options.body);

    expect(sentBody.question).toBe('How does checkout work?');
    expect(sentBody.conversation_id).toBe(42);
    expect(sentBody.symbol).toBe('save_order');
    expect(sentBody.file).toBe('shop/db.py');
    expect(sentBody.depth).toBe(2);
    expect(sentBody.history).toBeUndefined();
    expect(sentBody.unsupportedKey).toBeUndefined();
    expect(onEvent).toHaveBeenCalledWith({ type: 'token', content: 'hi' });
  });

  it('handles null or missing conversationId and null hints gracefully', async () => {
    mockFetch.mockResolvedValueOnce(
      sseStreamResponse(['data: {"type": "done"}\n\n'])
    );
    const onEvent = vi.fn();
    await askCodebaseQuestionStream(1, 'What is this repo?', null, onEvent);

    const [, options] = mockFetch.mock.calls[0];
    const sentBody = JSON.parse(options.body);
    expect(sentBody.question).toBe('What is this repo?');
    expect(sentBody.conversation_id).toBeNull();
    expect(onEvent).toHaveBeenCalledWith({ type: 'done' });
  });

  it('throws an error when SSE event type is error', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    mockFetch.mockResolvedValueOnce(
      sseStreamResponse(['data: {"type": "error", "message": "model overloaded"}\n\n'], cancel)
    );
    const onEvent = vi.fn();
    await expect(
      askCodebaseQuestionStream(1, 'Fail please', {}, onEvent)
    ).rejects.toThrow('model overloaded');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('reports an interrupted stream as a failed answer and sends the original turn id on retry', async () => {
    mockFetch.mockResolvedValueOnce(sseStreamResponse([
      ': heartbeat\n\n',
      'data: {"type": "token", "text": "partial answer"}\n\n',
    ]));
    const onEvent = vi.fn();

    await expect(askCodebaseQuestionStream(1, 'What calls checkout?', {}, onEvent, 7, {
      retryMessageId: 19,
    })).rejects.toThrow('The answer stream ended early');
    expect(onEvent).toHaveBeenCalledExactlyOnceWith({ type: 'token', text: 'partial answer' });
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toMatchObject({
      question: 'What calls checkout?',
      conversation_id: 7,
      retry_message_id: 19,
    });
  });

  it('dispatches auth:expired when stream returns 401', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(401, { detail: 'Unauthorized' }));
    const onEvent = vi.fn();
    await expect(
      askCodebaseQuestionStream(1, 'Auth test', {}, onEvent)
    ).rejects.toThrow('Unauthorized');
    expect(dispatchSpy).toHaveBeenCalledWith(expect.any(Event));
  });

  it('throws when browser does not support response.body stream', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: null,
      headers: new Headers(),
    });
    const onEvent = vi.fn();
    await expect(
      askCodebaseQuestionStream(1, 'No body', {}, onEvent)
    ).rejects.toThrow('does not support streamed responses');
  });
});

// ============================================
// Cold start: retry with backoff while the free-tier backend wakes up
// ============================================
describe('fetchWithWakeRetry / askCodebaseQuestionStream — backend cold start', () => {
  const NO_WAIT = [0, 0, 0]; // test hook: no real waiting between attempts

  function sseOk() {
    const encoder = new TextEncoder();
    let sent = false;
    return {
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: () => {
            if (!sent) {
              sent = true;
              return Promise.resolve({ value: encoder.encode('data: {"type":"done"}\n\n'), done: false });
            }
            return Promise.resolve({ value: undefined, done: true });
          },
        }),
      },
      headers: new Headers({ 'Content-Type': 'text/event-stream' }),
    };
  }

  it('retries a gateway 502 (non-JSON body) and then streams the answer', async () => {
    mockFetch
      .mockResolvedValueOnce(textResponse(502, 'Bad Gateway'))
      .mockResolvedValueOnce(textResponse(502, 'Bad Gateway'))
      .mockResolvedValueOnce(sseOk());
    const onEvent = vi.fn();
    const onWaking = vi.fn();

    await askCodebaseQuestionStream(1, 'q', {}, onEvent, 7, { onWaking, retryDelaysMs: NO_WAIT });

    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(onWaking).toHaveBeenCalledTimes(2);
    expect(onWaking).toHaveBeenNthCalledWith(1, { attempt: 1, maxAttempts: 3, delayMs: 0 });
    expect(onEvent).toHaveBeenCalledWith({ type: 'done' });
  });

  it('retries a 504 Gateway Timeout', async () => {
    mockFetch.mockResolvedValueOnce(textResponse(504, 'Timeout')).mockResolvedValueOnce(sseOk());
    await askCodebaseQuestionStream(1, 'q', {}, vi.fn(), null, { retryDelaysMs: NO_WAIT });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('retries a network failure ("Failed to fetch")', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(sseOk());
    const onWaking = vi.fn();
    await askCodebaseQuestionStream(1, 'q', {}, vi.fn(), null, { onWaking, retryDelaysMs: NO_WAIT });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(onWaking).toHaveBeenCalledOnce();
  });

  it('does NOT retry a 502 that the backend itself sent as JSON (AI provider failure)', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(502, { detail: 'The AI provider timed out.' }, { 'content-type': 'application/json' })
    );
    const onWaking = vi.fn();
    await expect(
      askCodebaseQuestionStream(1, 'q', {}, vi.fn(), null, { onWaking, retryDelaysMs: NO_WAIT })
    ).rejects.toThrow('The AI provider timed out.');
    expect(mockFetch).toHaveBeenCalledOnce();
    expect(onWaking).not.toHaveBeenCalled();
  });

  it.each([401, 404, 409, 429, 503])('does not retry HTTP %i', async (status) => {
    mockFetch.mockResolvedValueOnce(jsonResponse(status, { detail: 'nope' }));
    await expect(
      askCodebaseQuestionStream(1, 'q', {}, vi.fn(), null, { retryDelaysMs: NO_WAIT })
    ).rejects.toThrow();
    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it('gives up after the last delay with a readable "did not wake up" error', async () => {
    mockFetch.mockResolvedValue(textResponse(502, 'Bad Gateway'));
    const err = await askCodebaseQuestionStream(1, 'q', {}, vi.fn(), null, { retryDelaysMs: NO_WAIT }).catch(
      (e) => e
    );
    expect(mockFetch).toHaveBeenCalledTimes(NO_WAIT.length + 1);
    expect(err.code).toBe(BACKEND_WAKING_CODE);
    expect(err.message).toContain('did not wake up in time');
    expect(err.message).not.toContain('AI provider');
  });

  it('uses exponential backoff delays by default', async () => {
    const delays = [];
    mockFetch.mockResolvedValue(textResponse(504, 'Timeout'));
    await fetchWithWakeRetry('/x', {}, { retryDelaysMs: [1, 2, 4], onWaking: (i) => delays.push(i.delayMs) }).catch(() => {});
    expect(delays).toEqual([1, 2, 4]);
  });

  it('stops waiting when the caller aborts', async () => {
    mockFetch.mockResolvedValue(textResponse(502, 'Bad Gateway'));
    const controller = new AbortController();
    const promise = fetchWithWakeRetry('/x', {}, {
      retryDelaysMs: [60000],
      signal: controller.signal,
      onWaking: () => controller.abort(),
    });
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it('never repeats the request once the stream has started', async () => {
    mockFetch.mockResolvedValueOnce(sseOk());
    await askCodebaseQuestionStream(1, 'q', {}, vi.fn(), null, { retryDelaysMs: NO_WAIT });
    expect(mockFetch).toHaveBeenCalledOnce();
  });
});

describe('waitForBackendReady', () => {
  it('waits for readiness even if the service responds before the database is available', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(503, { status: 'unavailable' }))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'ready' }));
    await waitForBackendReady(undefined, [0]);
    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual(['/api/ready', '/api/ready']);
  });

  it('rejects when the backend never becomes ready within the retry budget', async () => {
    mockFetch.mockResolvedValue(textResponse(502, 'Bad Gateway'));
    await expect(waitForBackendReady(undefined, [0])).rejects.toMatchObject({ code: BACKEND_WAKING_CODE });
  });

  it('ignores a hosting splash page served with HTTP 200 until the real backend is ready', async () => {
    mockFetch.mockResolvedValueOnce(new Response('<html>Starting up</html>'))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'ready' }));
    await waitForBackendReady(undefined, [0]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('does not poll while the browser is offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    await expect(waitForBackendReady()).rejects.toMatchObject({ code: BACKEND_WAKING_CODE });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('cancels readiness polling during backoff without sending another probe', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mockFetch.mockResolvedValue(jsonResponse(503, { status: 'unavailable' }));
    const controller = new AbortController();
    const result = expect(waitForBackendReady(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });

    await vi.advanceTimersByTimeAsync(0);
    expect(mockFetch).toHaveBeenCalledOnce();
    controller.abort();
    await result;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('idle backend requests', () => {
  it('shares a readiness probe, holds writes until ready, and clears the wake notice after recovery', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    mockFetch.mockResolvedValueOnce(jsonResponse(200, { status: 'ok' }));
    await checkHealth();
    mockFetch.mockClear();
    vi.setSystemTime(Date.now() + 16 * 60_000);

    let finishProbe;
    mockFetch.mockImplementationOnce(() => new Promise((resolve) => { finishProbe = resolve; }));
    mockFetch.mockResolvedValue(jsonResponse(200, { ok: true }));
    const names = () => mockFetch.mock.calls.map(([url]) => url);
    const notices = [];
    window.addEventListener(BACKEND_WAKE_EVENT, (event) => notices.push(event.detail));

    const read = request('/repos');
    const write = request('/repos/7/tasks/generate', { method: 'POST' });
    const controller = new AbortController();
    const cancelled = expect(request('/repos/7', { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });

    expect(names()).toEqual(['/api/ready']);
    expect(notices).toEqual([]);
    await vi.advanceTimersByTimeAsync(1200);
    expect(notices).toEqual([true]);
    controller.abort();
    finishProbe(jsonResponse(200, { status: 'ready' }));

    await expect(Promise.all([read, write])).resolves.toEqual([{ ok: true }, { ok: true }]);
    await cancelled;
    expect(names()).toEqual(['/api/ready', '/api/repos', '/api/repos/7/tasks/generate']);
    expect(mockFetch.mock.calls[2][1].method).toBe('POST');
    expect(notices).toEqual([true, false]);
  });
});

// ============================================
// connectRepository() — Validation & Request
// ============================================
describe('connectRepository', () => {
  it('rejects invalid GitHub URL without calling fetch', async () => {
    const res = await connectRepository('https://gitlab.com/owner/repo');
    expect(res.success).toBe(false);
    expect(res.error).toContain('Invalid GitHub URL');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects invalid branch name without calling fetch', async () => {
    const res = await connectRepository('https://github.com/owner/repo', 'bad..branch');
    expect(res.success).toBe(false);
    expect(res.error).toContain('Invalid branch name');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('sends POST /repos on valid input and adapts response', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(202, { id: 10, url: 'https://github.com/owner/repo', status: 'queued' })
    );
    const res = await connectRepository('https://github.com/owner/repo', 'main', 'token123');
    expect(res.success).toBe(true);
    expect(res.repository.id).toBe('10');
    expect(res.repository.status).toBe('pending');

    const [url, options] = mockFetch.mock.calls[0];
    expect(url).toContain('/repos');
    expect(options.method).toBe('POST');
    const sent = JSON.parse(options.body);
    expect(sent.url).toBe('https://github.com/owner/repo');
    expect(sent.branch).toBe('main');
    expect(sent.access_token).toBe('token123');
  });

  it('returns success: false on backend error', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(409, { detail: 'Repository already exists' })
    );
    const res = await connectRepository('https://github.com/owner/repo');
    expect(res.success).toBe(false);
    expect(res.error).toBe('Repository already exists');
  });
});

// ============================================
// searchCode() & getImpactAnalysis()
// ============================================
describe('searchCode and getImpactAnalysis', () => {
  it('searchCode sends POST /search and returns hits', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, { hits: [{ file_path: 'a.py', score: 0.9 }] })
    );
    const res = await searchCode(5, 'checkout', 10);
    expect(res.success).toBe(true);
    expect(res.hits).toHaveLength(1);

    const [url, options] = mockFetch.mock.calls[0];
    expect(url).toContain('/repos/5/search');
    expect(JSON.parse(options.body)).toEqual({ query: 'checkout', k: 10 });
  });

  it('getImpactAnalysis builds correct query parameters and adapts report', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, {
        target: 'save_order',
        depth: 2,
        affected_symbols: [{ uid: 'charge_card', distance: 1 }],
        affected_files: [{ path: 'payments.py' }],
        explanation: 'Callers may break',
      })
    );
    const res = await getImpactAnalysis(1, { symbol: 'save_order', depth: 2, explain: true });
    expect(res.success).toBe(true);
    expect(res.target).toBe('save_order');
    expect(res.affectedSymbols).toHaveLength(1);
    expect(res.report.affectedSymbols).toHaveLength(1);

    const [url] = mockFetch.mock.calls[0];
    expect(url).toContain('symbol=save_order');
    expect(url).toContain('depth=2');
    expect(url).toContain('explain=true');
  });
});

// ============================================
// checkHealth() — request delegation (fetch is stubbed)
// ============================================
describe('checkHealth', () => {
  it('calls GET /health and returns backend health status', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, { status: 'ok', db: 'connected' })
    );
    const res = await checkHealth();
    expect(res).toEqual({ status: 'ok', db: 'connected' });

    const [url] = mockFetch.mock.calls[0];
    expect(url).toContain('/health');
  });
});

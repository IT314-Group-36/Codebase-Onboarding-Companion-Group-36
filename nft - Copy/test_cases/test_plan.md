# Comprehensive Non-Functional Testing Plan — Codebase Onboarding Companion

**Status:** Drafted from read-only repository audit (pending stakeholder SLA approval before execution)  
**Source References:** [nft/results/initial-audit.md](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/nft/results/initial-audit.md), [frontend/docs/testing/NON_FUNCTIONAL_TESTING.md](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/frontend/docs/testing/NON_FUNCTIONAL_TESTING.md), [frontend/docs/testing/GUI_TESTING.md](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/frontend/docs/testing/GUI_TESTING.md), [AGENTS.md](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/AGENTS.md)  
**Execution Status:** **NOT EXECUTED** (0 tests run; all target thresholds below are *proposed baselines* requiring approval prior to execution).

---

## 1. Global Prerequisites & Safety Boundaries

1. **Isolated Stack Only:** All tests target `http://127.0.0.1:5174` (`nft-web`, Nginx production build) and `http://127.0.0.1:8001` (`nft-api` inside Linux Docker container) backed by `nft-db` (`onboard_nft` on `127.0.0.1:5433`).
2. **External Service Mocking (`[SRC]`):**
   - `EMBED_BACKEND=hash` (eliminates Cloudflare Workers AI `10,000` neurons/day quota calls).
   - `ALLOW_LOCAL_REPOS=true` with synthetic Git repositories inside the container/mounted read-only test fixture volume (eliminates live GitHub cloning).
   - `LLM_API_KEY=""` for non-LLM tests, and a local deterministic SSE/JSON mock server for streaming Q&A / `/explain` tests (eliminates Gemini free-tier `LLM_MIN_INTERVAL_SECONDS=4` jitter and quota burn).
   - Local GitHub OAuth/API mock or seeded DB `User` rows + signed `session` cookies via `app.core.security.create_session_token`.
3. **Dual Rate-Limit Profiles (`[SRC]`):**
   - **Profile A (Guardrail Verification):** Default limits enabled (`RATE_LIMIT_ENABLED=true`: LLM `10/min`, Read `60/min`, Index `10/hr`, Refresh `5/hr`, Write `60/min`).
   - **Profile B (Capacity Benchmarking):** Isolated NFT container launched with elevated/disabled rate limits (`RATE_LIMIT_ENABLED=false`) strictly to measure raw API/DB throughput without artificial `429` rejections.
4. **No Untested Claims:** Do not fabricate metrics or mark unexecuted cases as `Passed`.

---

## 2. Category Test Plans (10 Categories)

### 2.1 Performance Testing

- **Objective:** Establish single-user frontend rendering and backend API response-time baselines against an optimized production build.
- **Actual Components Targeted (`[SRC]`):**
  - Backend: `GET /health`, `GET /ready`, `GET /auth/config`, `GET /auth/me`, `GET /repos`, `GET /repos/{id}/map`, `GET /repos/{id}/files`, `POST /repos/{id}/search`, `GET /repos/{id}/impact`, `POST /repos/{id}/ask/stream`.
  - Frontend: `LoginPage`, `DashboardPage`, `ExplorerPage`, `DependencyMapPage`, `QAPage` (`dist/` served via Nginx with gzip and `/assets/` immutable cache).
- **Scenarios:**
  - `PERF-01` *(maps to `NF-01`)*: Cold and warm Lighthouse / Playwright navigation timing across `/`, `/dashboard`, `/explorer/:id`, `/dependencies/:id`, `/qa/:id`.
  - `PERF-02`: Single-user (1–5 VU) API baseline latency across health, readiness, auth check, repo listing, file tree, module map, and hybrid `PgHybridRetriever` search (`EMBED_BACKEND=hash`).
  - `PERF-03` *(maps to `NF-04`)*: Streaming Q&A Time-To-First-Token (`conversation`/`sources`/`token` SSE events) and UI frame pacing using a deterministic local mock SSE stream.
  - `PERF-04`: Reindex embedding-reuse performance (`chunks.content_hash` cache hit path in `indexing.py:300-338`) vs. cold indexing.
- **Tools & Dependencies:** `k6`, `lighthouse`, `playwright`.
- **Metrics:** `LCP`, `INP`, `CLS`, `TTFB`, transfer size (KB), API `min`/`med`/`p90`/`p95`/`p99` latency (ms), SSE first-event latency (ms).
- **Automation Strategy:** **Fully automatable**.
- **Expected Outcomes *(Proposed Baseline)*:** Cold `LCP <= 2.5s`, `CLS <= 0.1`, `INP <= 200ms` on local desktop profile; `/health` & `/ready` P95 `< 50ms`; `/files`, `/map`, `/search` P95 `< 300ms` on medium synthetic repo.

---

### 2.2 Load Testing

- **Objective:** Measure system throughput, latency stability, and error rates under expected concurrent user traffic.
- **Actual Components Targeted (`[SRC]`):** FastAPI async request handlers, SQLAlchemy async pool (`DB_POOL_SIZE=5`, `DB_MAX_OVERFLOW=2`), `PgHybridRetriever`, `SlidingWindowLimiter`, Nginx `/api/` reverse proxy.
- **Scenarios:**
  - `LOAD-01`: Unauthenticated endpoint ramp (10 -> 25 -> 50 VUs over 4.5 min) on `/health`, `/ready`, `/auth/config`.
  - `LOAD-02`: Authenticated read workload (10 -> 25 concurrent synthetic users) rotating `GET /repos`, `GET /repos/{id}/files`, `GET /repos/{id}/map`, `POST /repos/{id}/search`, `GET /repos/{id}/impact` under **Profile B** (throughput) and **Profile A** (verify `429` + `Retry-After` accuracy at 61st read/min).
  - `LOAD-03`: Mixed read + write workload: `PUT /onboarding-tasks/{key}/progress`, `POST /conversations`, `POST /ask/stream` (mocked SSE) checking `pg_advisory_xact_lock(73636001)` (`storage.py:14-18`) contention.
  - `LOAD-04`: `Sidebar.jsx` navigation storm simulation (measuring repeated `GET /repos` requests generated per route transition).
- **Tools & Dependencies:** `k6`, Python session-seeding script (`nft/scripts/`).
- **Metrics:** Requests/sec (RPS), P95/P99 latency under concurrency, HTTP `2xx`/`429`/`5xx` ratios, DB pool wait errors, `storage_lock` transaction durations.
- **Automation Strategy:** **Fully automatable**.
- **Expected Outcomes *(Proposed Baseline)*:** Under expected concurrency (25 VUs), `0%` unexpected `5xx` errors, `< 1%` non-rate-limit failures, P95 `< 500ms` for read/search endpoints; under Profile A, `429` responses include valid integer `Retry-After` headers.

---

### 2.3 Stress Testing

- **Objective:** Identify breaking points, saturation thresholds, and graceful degradation beyond expected capacity.
- **Actual Components Targeted (`[SRC]`):** `InProcessQueue` (`MAX_CONCURRENT_INDEXING=1`), DB connection pool (`5+2 = 7` max connections), `check_job_slot` (`MAX_ACTIVE_JOBS_PER_USER=2`), `MAX_CONCURRENT_INDEXING` queue, Nginx `proxy_read_timeout 300s`.
- **Scenarios:**
  - `STRESS-01`: Step-up concurrency spike (50 -> 100 -> 150 -> 200 VUs) on `/ready` and `/repos/{id}/search` to saturate the `5+2` async DB pool (`connect_timeout=30s`) and single Uvicorn event loop.
  - `STRESS-02`: Concurrent repository indexing queue pressure: 5 distinct synthetic users each submitting `POST /repos` (10 queued jobs total) while `MAX_CONCURRENT_INDEXING=1`, verifying queue serialization (`queued` -> `indexing` -> `ready`), API responsiveness during active `tree-sitter` + threadpool indexing, and `429` enforcement on a 3rd active job per user (`MAX_ACTIVE_JOBS_PER_USER=2`).
  - `STRESS-03`: Post-spike recovery check: drop load back to 5 VUs and verify latency and `/ready` return to baseline without leaked DB connections or stuck `indexing` jobs.
- **Tools & Dependencies:** `k6`, `docker stats` telemetry collector (`nft/scripts/`).
- **Metrics:** Breaking-point VU count, `503`/`504`/timeout rates, event-loop lag, container memory peak, recovery duration after spike ends.
- **Automation Strategy:** **Fully automatable**.
- **Expected Outcomes *(Proposed Baseline)*:** API remains responsive (`/health` `< 100ms`) during background indexing; no OOM container kills; system recovers to baseline within `30s` after spike termination.

---

### 2.4 Volume Testing

- **Objective:** Validate correctness, storage-budget enforcement, and latency when processing large repositories, large graphs, and full database tables.
- **Actual Components Targeted (`[SRC]`):** `analyze_checkout` (`MAX_CHUNKS=5000`, `MAX_FILE_BYTES=200 KB`, `MAX_FILES=20000`, `MAX_TOTAL_BYTES=60 MB`), `clone_limits.py` (`MAX_CLONE_BYTES=200 MiB`, `MAX_CHECKOUT_BYTES=100 MiB`, `MAX_CLONE_FILE_BYTES=20 MiB`), `storage.py` (`STORAGE_BUDGET_BYTES=400 MiB`), `MAX_TOTAL_CHUNKS=60000`, `MAX_MESSAGES_PER_CONVERSATION=100`, `MAX_MESSAGE_CONTENT_BYTES=32000`, `ExplorerPage`, `DependencyMapPage`.
- **Scenarios:**
  - `VOL-01`: Multi-tier synthetic repo indexing (Small: 50 files / ~200 chunks; Medium: 500 files / ~2,000 chunks; Large: 2,500 files / `> 5,000` chunks verifying file-ranking & `MAX_CHUNKS=5000` cap).
  - `VOL-02`: Clone guardrail boundary tests (Linux container): synthetic repo with `> 20 MiB` single blob (`MAX_CLONE_FILE_BYTES`), `> 100 MiB` tree (`MAX_CHECKOUT_BYTES`), and `> 200 KB` source file (`MAX_FILE_BYTES` skip in `analyze_checkout`, `500 KB` cap in `/source/{path}`).
  - `VOL-03`: Database quota & storage-budget saturation: populate `onboard_nft` approaching `MAX_CONVERSATIONS_PER_REPO=20`, `MAX_MESSAGES_PER_CONVERSATION=100`, `MAX_TASK_PROGRESS_PER_REPO=200`, and `STORAGE_BUDGET_BYTES` (configurable lower value in NFT env e.g. `10 MiB` for fast verification), confirming `503`/`403` enforcement and `DELETE /conversations/{id}` + `DELETE /repos/{id}` capacity reclamation.
  - `VOL-04` *(maps to `NF-02`, `NF-03`)*: Render large file tree (2,000+ files) in `ExplorerPage` and high-node cyclic/shared graph in `DependencyMapPage` (`@xyflow/react` + `dagre`).
- **Tools & Dependencies:** Python synthetic Git repo & DB generator (`nft/scripts/`), `k6`, Playwright.
- **Metrics:** Indexing stage timings (`clone`, `analyze`, `embed`, `save`, `describe`), Postgres table sizes, query latency on `PgHybridRetriever` exact scan (`repo_id` filtered), browser memory & interaction latency.
- **Automation Strategy:** **Fully automatable** (using lower configurable `STORAGE_BUDGET_BYTES` in `nft.env` for deterministic cap verification).
- **Expected Outcomes *(Proposed Baseline)*:** Caps reject oversized inputs cleanly via `CloneLimitError`/`HTTP 403`/`HTTP 503`/`HTTP 413` without crashing `nft-api`; exact pgvector + GIN FTS search remains `< 500ms` at 5,000 chunks/repo.

---

### 2.5 Server Testing

- **Objective:** Verify backend container stability, resource bounds, process isolation, health/readiness endpoints, and logging hygiene.
- **Actual Components Targeted (`[SRC]` / `[CFG]`):** `backend/Dockerfile` (non-root user `app` uid `10001`), `app/main.py` (`/health`, `/ready`), `clone_worker.py` (`RLIMIT_AS=256 MiB`, `RLIMIT_CPU=120s` on Linux), `InProcessQueue`, `WORK_DIR` cleanup (`safe_rmtree`), `errors.py` (8-char reference IDs).
- **Scenarios:**
  - `SRV-01`: Container startup, Alembic `upgrade head` idempotency, non-root `id -u != 0`, and `WORK_DIR` write/cleanup verification (`safe_rmtree` leaves zero residual clone directories after ready/failed jobs).
  - `SRV-02`: `/health` vs. `/ready` differentiation under isolated `nft-db` pause/stop (`GET /health` -> `200`, `GET /ready` -> `503` within ~3s with `Cache-Control: no-store` and no leaked DB credentials).
  - `SRV-03`: Container CPU, RAM, and file-descriptor monitoring (`docker stats`) across idle, active indexing, and concurrent read loads; verify `clone_worker` Linux `rlimit` triggers cleanly on synthetic memory/CPU stress repo.
  - `SRV-04`: `InProcessQueue` timeout (`JOB_TIMEOUT_SECONDS`) and shutdown/restart recovery (`recover_interrupted_jobs()` marks `queued`/`indexing`/`pending` rows as `failed` cleanly).
- **Tools & Dependencies:** Docker CLI (`docker stats`, `docker logs`), Python `httpx`.
- **Metrics:** Container RSS memory (MiB), CPU %, `/tmp/onboarding_work` residual byte count (`0 B`), `/ready` failure response time (`<= 3.5s`).
- **Automation Strategy:** **Fully automatable** inside Linux Docker containers (`[SRC]`: Windows host skips `rlimit`, so container execution is mandatory).
- **Expected Outcomes *(Proposed Baseline)*:** Zero leaked temp directories in `WORK_DIR`, zero secret/traceback strings in API responses, `/ready` returns `503` within 3.5s on DB outage.

---

### 2.6 GUI Testing

- **Objective:** Validate rendered UI responsiveness, layout stability, streaming behavior, polling updates, and state transitions in real browsers (complementing—not duplicating—[frontend/docs/testing/GUI_TESTING.md](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/frontend/docs/testing/GUI_TESTING.md)).
- **Actual Components Targeted (`[SRC]`):** All 12 React pages, `RequireAuth`, `Sidebar`, `CodebaseGraph` (`@xyflow/react` + `dagre`), `ConfirmDialog`, `AskQuestionsModal`, `LoadingState`/`ErrorState`.
- **Scenarios:**
  - `GUI-NFT-01` *(maps to `NF-02`, `GUI-06`)*: `ExplorerPage` tree expand/collapse, search filter, syntax highlighting (`highlightLine`), and line-range jump on large files.
  - `GUI-NFT-02` *(maps to `NF-03`, `GUI-14`, `GUI-15`)*: `DependencyMapPage` React Flow node expand/collapse, search, layer filter, zoom/fit/fullscreen + Escape, verifying no UI freeze on dense/cyclic graphs.
  - `GUI-NFT-03` *(maps to `NF-04`, `GUI-08`, `GUI-09`)*: `QAPage` SSE streaming of `> 4,000`-char Unicode/emoji response while scrolling; verify `32,000`-byte cap handling and retry behavior without duplicate visible failed turns.
  - `GUI-NFT-04` *(maps to `NF-05`)*: Repeated navigation cycles (`Dashboard -> Explorer -> Dependencies -> QA -> History -> Settings`) checking JS heap growth and `ConnectRepoPage` polling interval cleanup on unmount.
  - `GUI-NFT-05` *(checks known risk `api.js:338-357`, `QAPage.jsx:182`)*: Verify visible UI state when `/source/{path}` returns `403`/`413` or `/search` returns `500`/`429`.
- **Tools & Dependencies:** Playwright (real browser against `nft-web` on `127.0.0.1:5174`), CDP Performance/Memory metrics.
- **Metrics:** Interaction latency (ms), Long Tasks (`> 50ms`), JS heap delta across 10 navigation cycles, console/page errors (`0` uncaught exceptions).
- **Automation Strategy:** **Fully automatable** (Playwright) + visual screenshot review.
- **Expected Outcomes *(Proposed Baseline)*:** No uncaught JS errors, no leaked polling timers after route exit, no sustained heap runaway after GC settle, interactive controls respond `< 200ms`.

---

### 2.7 Reliability Testing

- **Objective:** Verify graceful failure handling, data integrity, and automated/user recovery across transient network, provider, and container faults.
- **Actual Components Targeted (`[SRC]`):** `ConnectRepoPage.jsx` polling (`1500ms`), `OnboardingPage.jsx` issue-sync polling (`2000ms`), `QAPage.jsx` SSE stream & `finally` pending-message cleanup (`repos.py:366-373`), `tasks.py` optimistic progress rollback, `main.py:29` `recover_interrupted_jobs()`, `api.js:99-101` (`auth:expired`).
- **Scenarios:**
  - `REL-01` *(maps to `NF-08`)*: Network offline/drop during `ConnectRepoPage` indexing poll and `OnboardingPage` task save (`PUT .../progress`) -> restore connectivity -> verify clear recovery error and zero false-saved state.
  - `REL-02` *(maps to `NF-08`)*: Mid-stream client abort and mid-stream HTTP `502`/truncated non-JSON frame on `POST /repos/{id}/ask/stream` -> verify backend `finally` marks assistant message `failed` (so chat deletion works instead of returning `409`) and verify UI behavior (`api.js:596` `JSON.parse` edge case).
  - `REL-03`: Isolated `nft-db` stop/start while `nft-api` is running -> verify `/ready` transitions `200 -> 503 -> 200` automatically via `pool_pre_ping=True`.
  - `REL-04`: `nft-api` restart (`docker restart nft-api`) mid-indexing -> verify `recover_interrupted_jobs()` marks `indexing` repo and `pending` message as `failed` cleanly with user-actionable re-index message.
- **Tools & Dependencies:** Playwright (`page.route` / `context.setOffline`), Docker CLI (`nft-db` / `nft-api` only), Python `httpx`.
- **Metrics:** Recovery time (s), failed-state accuracy in Postgres, zero stuck `indexing`/`pending` rows after restart, user error message clarity.
- **Automation Strategy:** **Partially automatable** (Playwright + Docker fault scripts automated; error-message clarity review manual).
- **Expected Outcomes *(Proposed Baseline)*:** Zero orphaned `indexing` or `pending` records after restart; DB pool reconnects automatically once `nft-db` recovers; UI never displays false success on failed writes.

---

### 2.8 Usability Testing

- **Objective:** Evaluate accessibility compliance, keyboard operability, reduced-motion respect, and clarity of user feedback.
- **Actual Components Targeted (`[SRC]`):** All pages, `a11y.css` (`prefers-reduced-motion`, `.cv-sr-only`), `useReducedMotion.js` (`cv-motion`), `MotionToggle.jsx`, `QAStates.jsx` (`QAAnnouncer`), `ConfirmDialog.jsx`, `Toast.jsx`.
- **Scenarios:**
  - `USE-01` *(maps to `NF-06`)*: Automated `axe-core` + Lighthouse accessibility scan across all 12 routes (color contrast, ARIA labels, headings, landmark roles, form labels).
  - `USE-02` *(maps to `GUI-18`)*: Keyboard-only navigation (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`) through `Sidebar`, `ExplorerPage` tree, `DependencyMapPage` graph controls, and modals (`ConfirmDialog`, `AskQuestionsModal` focus placement/trap/backdrop behavior during loading).
  - `USE-03` *(maps to `NF-07`)*: Toggle OS `prefers-reduced-motion: reduce` and in-app `MotionToggle` -> verify `data-motion="reduce"` disables animations while keeping `cv-loading__spinner` visibly distinct (`a11y.css:26-29`).
  - `USE-04`: Manual screen-reader / live-region (`QAAnnouncer`) and error-clarity review (`parseIndexingError` messages, rate-limit `429` messages, LLM-unconfigured fallback guidance).
- **Tools & Dependencies:** `@axe-core/playwright`, Lighthouse, Playwright keyboard/emulation + manual human accessibility & heuristic evaluation.
- **Metrics:** Critical/serious `axe-core` violation count, Lighthouse A11y score, keyboard reachability pass count, focus-trap/restoration pass count.
- **Automation Strategy:** **Partially automatable** (`axe-core`, Lighthouse, reduced-motion CSS assertions automated; **screen-reader announcements, focus ergonomics, and copy clarity require manual testing**).
- **Expected Outcomes *(Proposed Baseline)*:** `0` Critical/Serious WCAG 2.1 AA `axe-core` violations; full keyboard reachability of primary flows; `prefers-reduced-motion` honored cleanly.

---

### 2.9 Compatibility Testing

- **Objective:** Verify consistent layout, CSS rendering, SSE streaming, and interactive behavior across approved browsers and viewport sizes.
- **Actual Components Targeted (`[SRC]`):** Responsive CSS across `AppLayout`, `Sidebar` (mobile overlay), `ExplorerPage` (mobile tree drawer), `DependencyMapPage` (`@xyflow/react`), `QAPage` (`ReadableStream` + `TextDecoder`), `DimensionalProgressRing` / `LiquidChromeOrb` (`components/3d/`).
- **Scenarios:**
  - `COMP-01` *(maps to `NF-12`)*: Matrix execution of core flows (Login -> Dashboard -> Explorer -> Dependencies -> QA -> Onboarding -> Settings) across Chromium, Firefox, and WebKit.
  - `COMP-02` *(maps to `GUI-19`)*: Viewport responsiveness matrix: Desktop (`1440x900`, `1280x720`), Tablet (`768x1024`), Mobile (`390x844`, `360x800`) checking horizontal overflow, modal clipping, and mobile sidebar drawer usability.
  - `COMP-03`: Browser SSE `ReadableStream` + `TextDecoder` compatibility verification in Chromium, Firefox, and WebKit.
- **Tools & Dependencies:** Playwright (Chromium, Firefox, WebKit) + **manual check on physical mobile device / native Safari if required outside Windows**.
- **Metrics:** Layout overflow pixels (`scrollWidth <= clientWidth`), clipped interactive elements count, per-browser pass/fail matrix.
- **Automation Strategy:** **Partially automatable** (Playwright desktop/emulated viewports automated; real mobile Safari / hardware GPU 3D rendering check manual).
- **Expected Outcomes *(Proposed Baseline)*:** Zero blocking functional or layout regressions across desktop `1280x720`+ and mobile `390x844` viewports in all three Playwright engines.

---

### 2.10 Security Testing (Non-Destructive Only)

- **Objective:** Verify authentication/session integrity, authorization isolation, secret protection, HTTP security headers, and dependency vulnerability hygiene without performing destructive attacks.
- **Actual Components Targeted (`[SRC]` / `[CFG]`):** `auth.py`, `deps.py`, `security.py`, `repos.py`, `secrets.py`, `repo.py` (`validate_repo_url`, `validate_branch`), `nginx-security-headers.conf`, `vercel.json`, `backend/uv.lock`, `frontend/package-lock.json`.
- **Scenarios:**
  - `SEC-01` *(maps to `NF-09`)*: Unauthenticated access (`401`) across all `/repos/*`, `/github/*`, `/auth/me` endpoints; forged/tampered/expired `session` cookie rejection; `POST /auth/logout` & `POST /auth/logout-all` `session_version` invalidation of previously copied cookies.
  - `SEC-02` *(maps to `NF-09`)*: Cross-user authorization boundary (IDOR check): `userB` requesting `userA`'s `repo_id`, `conversation_id`, `/files`, `/source`, `/map`, `/explain`, `/impact`, `/onboarding-tasks` -> must return `404` (same as non-existent ID, preventing enumeration).
  - `SEC-03` *(maps to `NF-10`)*: Sensitive-file & secret-redaction checks: verify `.env` / `*.pem` / `credentials*` return `403` on `/source/{path}`, non-sensitive files with embedded synthetic secrets are redacted (`[REDACTED_SECRET]`), and `repo.py` rejects `file://`, `http://`, SSH URLs, path traversal (`../`), and invalid branch names (`422`).
  - `SEC-04` *(maps to `NF-10`)*: Cookie attributes (`HttpOnly`, `SameSite=Lax`), `ENABLE_DOCS=false` (`/docs`, `/openapi.json` -> `404`), `nginx-security-headers.conf` verification (`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Content-Security-Policy-Report-Only` console violation check).
  - `SEC-05`: Passive dependency audit inspection (`pip-audit` on exported `uv.lock`, `npm audit` on `package-lock.json` via read-only/CI inspection) and passive OWASP ZAP baseline scan against `127.0.0.1:5174` / `127.0.0.1:8001`.
- **Tools & Dependencies:** Python `httpx` security verification scripts (`nft/scripts/`), Playwright (cookie/CSP console checks), OWASP ZAP baseline (passive only), `pip-audit` / `npm audit`.
- **Metrics:** Auth/IDOR pass rate (`100%`), sensitive-file leak count (`0`), security header presence matrix, high/critical CVE count in lockfiles.
- **Automation Strategy:** **Partially automatable** (API boundary/redaction/header checks automated; manual threat-model review of logs, CSP console reports, and `secrets.py` edge cases).
- **Expected Outcomes *(Proposed Baseline)*:** `0` cross-user data leaks, `0` unredacted synthetic secrets in API/browser storage/logs, `100%` rejection of invalid repo URLs and revoked cookies.

---

## 3. Consolidated Automation & Infrastructure Readiness Summary

| Category | Scenarios | Automation Classification | Blocked Until |
|---|---|---|---|
| Performance | `PERF-01..04` | **Fully automatable** | Isolated NFT stack + `k6` / `lighthouse` / `playwright` |
| Load | `LOAD-01..04` | **Fully automatable** | Isolated NFT stack + `k6` + synthetic session seeder |
| Stress | `STRESS-01..03` | **Fully automatable** | Isolated Linux Docker stack + `k6` + `docker stats` |
| Volume | `VOL-01..04` | **Fully automatable** | Isolated `nft-db` + synthetic Git repo generator |
| Server | `SRV-01..04` | **Fully automatable** | Linux Docker daemon running (`nft-api`, `nft-db`) |
| GUI | `GUI-NFT-01..05` | **Partially -> Fully automatable** | Playwright + `nft-web` (`dist/`) + seeded data |
| Reliability | `REL-01..04` | **Partially automatable** | Playwright + isolated Docker fault scripts + manual copy review |
| Usability | `USE-01..04` | **Partially automatable + Manual** | `axe-core`/Lighthouse + manual keyboard/screen-reader review |
| Compatibility | `COMP-01..03` | **Partially automatable + Manual** | Playwright 3-engine browsers + optional manual device review |
| Security (safe) | `SEC-01..05` | **Partially automatable + Manual** | Isolated NFT stack + dual test users + manual threat/CSP review |

# Initial Application Audit & NFT Feasibility Assessment

**Project:** Codebase Onboarding Companion (`CODEVERSE`)  
**Audited Branch:** `non-functional-testing` (commit `25d30a6`, aligned with `main`)  
**Audit Date:** 2026-11-29  
**Audit Mode:** Strictly READ-ONLY inspection (no tests executed; no application code, existing tests, dependencies, or Docker resources modified).

---

## Evidence Provenance Legend

Throughout this audit, every finding is tagged with its verification basis:
- **[SRC]** Verified from source code
- **[CFG]** Verified from configuration files
- **[ENV]** Observed through read-only environment inspection
- **[INF]** Inferred from architecture/configuration, not yet verified at runtime
- **[UNK]** Unknown or requiring human confirmation / live runtime verification

---

## 1. Executive Summary

This audit evaluates the architecture, endpoints, database, Docker configuration, safety boundaries, existing test suites, and non-functional testing (NFT) readiness of **Codebase Onboarding Companion**.

- **NFT Workspace Status ([ENV]):** `nft/` currently contains only `nft/README.md`, `nft/results/initial-audit.md`, and 15 empty category/output folders. Neither a complete NFT test plan nor `nft-test-kit` scripts exist in `nft/` on this branch.
- **NFT Docker Isolation Status ([CFG]/[ENV]):** **NOT CONFIGURED.** No NFT Docker Compose override, dedicated network, disposable volume, or non-conflicting port mapping exists. Docker Desktop is currently stopped, so live containers/volumes/networks are **NOT VERIFIED** (`[UNK]`).
- **Missing Tooling & Dependencies ([ENV]):** `backend/.venv`, `frontend/node_modules`, `frontend/dist`, `uv`, `k6`, `jmeter`, `playwright`, and `lighthouse` are not installed in the local workspace/PATH.
- **Production Safety Posture ([SRC]/[CFG]):** No `.env` files with live secrets exist locally (`[ENV]`). However, production URLs for Vercel and Render are committed in `frontend/vercel.json` and `DEPLOYMENT.md`, `Settings.database_url` defaults to the local development DB (`onboard`), and `backend/tests/conftest.py` executes `alembic downgrade("base")` and `TRUNCATE ... CASCADE` on whichever `DATABASE_URL` is active.
- **Readiness Gate:** **BLOCKED FOR EXECUTION** until an isolated NFT Docker/PostgreSQL environment, mocked external service boundaries (`EMBED_BACKEND=hash`, stubbed LLM/GitHub), approved baseline thresholds, and reviewed test scripts are put in place.

---

## 2. Repository Structure

Observed via read-only directory listing (`[ENV]`):

```text
Codebase-Onboarding-Companion-Group-36/
├── .github/
│   ├── CICD_SETUP.md
│   └── workflows/
│       ├── ci.yml                     # Backend (pytest+pgvector), Frontend (vitest+eslint+build), Docker smoke, pip-audit/npm audit
│       └── verify-deployment.yml      # Manual dispatch check against deployed Render /ready
├── backend/
│   ├── ai_pipeline/                   # 17 modules: clone, clone_limits, clone_worker, parser, chunker, graph, embeddings, llm, etc.
│   ├── alembic/                       # env.py + 8 migrations (0001..0008)
│   ├── app/
│   │   ├── api/                       # auth.py, deps.py, github.py, history.py, repos.py, tasks.py
│   │   ├── core/                      # config.py, ratelimit.py, security.py
│   │   ├── db/                        # base.py, session.py
│   │   ├── services/                  # conversations, errors, explain, github, graph_service, impact_qa, indexing, issues, jobs, limits, qa, retrieval, runtime, storage, tasks
│   │   ├── main.py                    # FastAPI app, lifespan, CORS, /health, /ready
│   │   ├── models.py                  # 12 SQLAlchemy ORM models (+ alembic_version = 13 tables)
│   │   └── schemas.py                 # Pydantic v2 request/response schemas
│   ├── scripts/verify_deployment.py   # Read-only /ready revision checker
│   ├── tests/                         # 31 test_*.py files + conftest.py + __init__.py (UNTOUCHED)
│   ├── Dockerfile                     # python:3.12-slim-bookworm + uv + non-root user `app`
│   ├── pyproject.toml & uv.lock
│   └── .env.example
├── frontend/
│   ├── docs/                          # Testing handoff guides at the time of the audit
│   ├── public/
│   ├── src/
│   │   ├── components/                # UI primitives, 3d/, graph/ (React Flow + Dagre)
│   │   ├── context/                   # AuthContext.jsx, AuthContextBase.js, useAuth.js
│   │   ├── hooks/                     # useReducedMotion.js
│   │   ├── layouts/                   # AppLayout.jsx
│   │   ├── pages/                     # 12 page modules
│   │   ├── services/                  # api.js, adapters.js, explorerService.js, impactService.js, qaService.js, repositoryService.js, searchService.js
│   │   ├── styles/                    # global.css, a11y.css, ember.css, variables.css
│   │   └── utils/                     # github.js, navLabels.js, toast.js
│   ├── tests/                         # 5 white-box Vitest test files + setup.js + README.md (UNTOUCHED)
│   ├── Dockerfile                     # Multi-stage: deps -> dev (Vite) / build -> prod (nginx:1.27-alpine)
│   ├── nginx.conf & nginx-security-headers.conf
│   ├── vercel.json                    # Rewrites /api/* -> Render production URL + headers
│   ├── vite.config.js & vitest.config.js & eslint.config.js
│   ├── package.json & package-lock.json
│   └── .env.example
├── nft/                               # Independent NFT workspace (currently skeleton + README + this audit)
├── AGENTS.md                          # Autonomous NFT engineer instructions
├── DEPLOYMENT.md                      # Production Neon + Render + Vercel deployment guide
├── docker-compose.yml                 # Local stack: db, migrate, api, web
├── docker-compose.dev.yml             # Dev hot-reload overrides
└── .env.example
```

---

## 3. Backend Architecture

Verified from `backend/app/`, `backend/ai_pipeline/`, and `backend/pyproject.toml` (`[SRC]` / `[CFG]`):

- **Entry Point & Lifespan (`backend/app/main.py:24-52`):**
  - Instantiates `FastAPI(title="Codebase Onboarding Companion", version="0.2.0", lifespan=lifespan, **docs_urls(get_settings().enable_docs))`. Interactive Swagger/ReDoc/OpenAPI docs are disabled by default (`ENABLE_DOCS=false`).
  - On startup (`lifespan`), calls `await recover_interrupted_jobs()` (`backend/app/services/jobs.py:103-118`) which marks any leftover `queued`/`indexing` repositories, `queued`/`syncing` issue syncs, and `pending` assistant `ConversationMessage` rows as `failed`.
  - Initializes `app.state.queue = InProcessQueue(settings.max_concurrent_indexing, settings.job_timeout_seconds)` (`MAX_CONCURRENT_INDEXING=1`, `JOB_TIMEOUT_SECONDS=1800` by default).
  - Applies `CORSMiddleware` with `allow_origins=get_settings().cors_origins`, `allow_credentials=True`, `allow_methods=["*"]`, `allow_headers=["*"]`.
- **Singletons & Runtime (`backend/app/services/runtime.py:9-24`):**
  - `get_llm()` (`@lru_cache`) builds a LangChain chat model via `ai_pipeline/llm.py:build_chat_model` (`InMemoryRateLimiter` with `LLM_MIN_INTERVAL_SECONDS=4.0`, `timeout=60`, `max_retries=4`) or returns `None` when `LLM_API_KEY` is empty.
  - `get_embedder()` constructs either `CloudflareEmbeddings` (`EMBED_BACKEND=cloudflare`, `@cf/baai/bge-small-en-v1.5`, 384 dims) or `HashEmbeddings` (`EMBED_BACKEND=hash`, deterministic offline vectors for tests).
- **Authentication & Authorization (`backend/app/api/auth.py`, `backend/app/api/deps.py`, `backend/app/core/security.py`):**
  - GitHub OAuth flow uses a short-lived `HttpOnly` `oauth_state` cookie (`SameSite=Lax`, 600s TTL) to prevent login CSRF.
  - User's GitHub OAuth token is encrypted with Fernet (`MultiFernet` supporting key rotation via comma-separated `TOKEN_ENCRYPTION_KEY`) before DB storage (`users.encrypted_access_token`).
  - Session cookie (`session`, signed with `itsdangerous.URLSafeTimedSerializer`, `SESSION_SECRET >= 32` chars, 7-day TTL, `HttpOnly`, `SameSite=Lax`, `COOKIE_SECURE=false` locally) stores `{"uid": user.id, "ver": user.session_version}`.
  - Every authenticated route checks `get_current_user` (`deps.py:51-54`, returning `401` if missing/tampered/expired or `user.session_version != version`). `POST /auth/logout` and `POST /auth/logout-all` atomically increment `users.session_version` to revoke all sessions server-side.
  - Every `/repos/{repo_id}*` route depends on `get_user_repo` or `get_ready_user_repo` (`deps.py:57-70`), returning `404` for unowned repos (preventing ID probing) and `409` when `repo.status != "ready"`.
- **Rate Limiting & Quotas (`backend/app/core/ratelimit.py`, `backend/app/services/limits.py`, `backend/app/services/storage.py`):**
  - In-memory `SlidingWindowLimiter` (`RATE_LIMIT_ENABLED=true`): `llm` (`10/min`, `100/hr`), `read` (`60/min`), `index` (`10/hr`), `refresh` (`5/hr`), `write` (`60/min`); returns `429` with `Retry-After`.
  - Per-user & global quotas: `MAX_REPOS_PER_USER=5` (`403`), `MAX_ACTIVE_JOBS_PER_USER=2` (`429`), `MAX_TOTAL_CHUNKS=60000` (`503`/indexing failure), `MAX_CONVERSATIONS_PER_REPO=20`, `MAX_CONVERSATIONS_PER_USER=100`, `MAX_TOTAL_CONVERSATIONS=5000`, `MAX_MESSAGES_PER_CONVERSATION=100`, `MAX_MESSAGES_PER_USER=2000`, `MAX_TOTAL_MESSAGES=20000`, `STORAGE_BUDGET_BYTES=400 MiB` serialized via `pg_advisory_xact_lock(73636001)` (`storage.py:14-18`).
- **Repository Cloning, Parsing & Indexing (`backend/app/services/indexing.py`, `backend/ai_pipeline/`):**
  - `validate_repo_url` (`repo.py:49-60`) restricts URLs to `https://github.com/<owner>/<repo>` unless `ALLOW_LOCAL_REPOS=true`.
  - Git execution (`clone_limits.py`, `clone_worker.py`) uses allow-listed env vars (`_GIT_ENV_KEEP`), `GIT_LFS_SKIP_SMUDGE=1`, shallow no-checkout clone, pre-checkout size verification (`MAX_CHECKOUT_BYTES=100 MiB`, `MAX_CLONE_FILE_BYTES=20 MiB`, `MAX_FILES=20000`), aggregate disk watchdog (`MAX_CLONE_BYTES=200 MiB`), wall-clock timeout (`CLONE_TIMEOUT_SECONDS=300`), and **on Linux only** (`sys.platform == "linux"`), hard per-process `RLIMIT_AS` (`256 MiB`) and `RLIMIT_CPU` (`120s`).
  - `analyze_checkout` (`pipeline.py:46-104`) skips `SENSITIVE_PATTERNS`, binary/NUL files, lockfiles/minified assets, files `> 200 KB`, caps total read bytes (`60 MB`), redacts secrets (`secrets.py`), parses Python/JS/JSX/TS/TSX via `tree-sitter` (thread-local parsers), builds NetworkX import/call graphs, ranks files, and creates up to `MAX_CHUNKS=5000` chunks.
  - `_embed_all` (`indexing.py:79-119`) reuses cached embeddings by `content_hash` and batches new chunks longest-first (`EMBED_BATCH_SIZE=128`), updating `Repository.index_report` progress in DB. `_save` (`indexing.py:127-170`) performs an atomic DB swap under `lock_storage`, and `finally` deletes the temp clone (`safe_rmtree`, `indexing.py:367`).
- **Retrieval, Q&A, Streaming & Impact (`retrieval.py`, `qa.py`, `impact_qa.py`, `explain.py`):**
  - `PgHybridRetriever` (`retrieval.py:26-73`) runs pgvector cosine distance (`limit 30`) + Postgres `to_tsquery('simple', ...)` (`limit 30`), fused with Reciprocal Rank Fusion (`1 / (60 + rank)`).
  - `/ask/stream` (`repos.py:170-382`) reserves user+pending-assistant rows before generation (`reserve_turn`), streams SSE (`conversation`, `sources`, `token`, `result`, `error`, `done`), enforces `MAX_MESSAGE_CONTENT_BYTES=32000` and `CONVERSATION_STREAM_TIMEOUT_SECONDS=120`, and marks interrupted/cancelled pending answers `failed` in `finally`.
- **Error Handling & Health (`errors.py`, `main.py:54-74`):**
  - Internal exceptions are logged server-side with an 8-char `reference` UUID; user-facing errors use fixed `PublicError` / `CloneLimitError` strings so raw Git/SQL traces do not leak.
  - `GET /health` returns `{"status": "ok"}` (no DB call); `GET /ready` runs `SELECT 1` inside `asyncio.timeout(3)`, returns `Cache-Control: no-store`, `200` with optional 40-hex `RENDER_GIT_COMMIT`, or `503 {"status": "unavailable"}`.
- **File Uploads:** None implemented (`[SRC]`). Source files are cloned from Git/local path or fetched on demand from GitHub via `/repos/{id}/source/{path}`.

---

## 4. Actual API Endpoint Inventory

All endpoints verified directly from `backend/app/main.py` and `backend/app/api/*.py` (`[SRC]`):

| Method | Path | Auth / Dependencies | Rate Limit Bucket | Purpose | Source Location |
|---|---|---|---|---|---|
| `GET` | `/health` | None | None | Liveness probe (no DB access) | `app/main.py:54-56` |
| `GET` | `/ready` | None | None | DB readiness (`SELECT 1`, 3s timeout, `no-store`) | `app/main.py:59-74` |
| `GET` | `/auth/config` | None | None | Returns `{"github_login_enabled": bool}` | `app/api/auth.py:52-54` |
| `GET` | `/auth/github/login` | None | None | Sets `oauth_state` cookie, 302 to GitHub | `app/api/auth.py:57-66` |
| `GET` | `/auth/github/callback` | `oauth_state` cookie | None | OAuth code exchange, upserts `User`, sets `session` cookie | `app/api/auth.py:89-113` |
| `GET` | `/auth/me` | `get_current_user` | None | Current user profile + `github_connected` | `app/api/auth.py:116-120` |
| `POST` | `/auth/logout` | `get_optional_user` | None | Increments `session_version`, clears cookie | `app/api/auth.py:136-144` |
| `POST` | `/auth/logout-all` | `get_current_user` | None | Revokes all device sessions, clears cookie | `app/api/auth.py:147-151` |
| `POST` | `/auth/github/disconnect` | `get_current_user` | None | Revokes token at GitHub, clears encrypted token | `app/api/auth.py:154-184` |
| `GET` | `/github/repos` | `get_current_user` | None | Lists signed-in user's GitHub repos (`page`, `per_page`, `q`) | `app/api/github.py:22-33` |
| `GET` | `/github/branches` | `get_current_user` | None | Lists branches for `owner/name` | `app/api/github.py:36-43` |
| `POST` | `/repos` | `limit_index` | `index` (10/hr) | Register & queue repo indexing (`202`, idempotent) | `app/api/repos.py:100-119` |
| `GET` | `/repos` | `get_current_user` | None | List owned repositories | `app/api/repos.py:409-412` |
| `GET` | `/repos/{repo_id}` | `get_user_repo` | None | Repo detail, status, stage, warnings, report | `app/api/repos.py:415-417` |
| `POST` | `/repos/{repo_id}/reindex` | `get_user_repo` + `limit_index` | `index` (10/hr) | Queue atomic re-index (`202`) | `app/api/repos.py:420-431` |
| `DELETE` | `/repos/{repo_id}` | `get_user_repo` | None | Delete owned repo + cascade (`204`, `409` if active) | `app/api/repos.py:90-97` |
| `GET` | `/repos/{repo_id}/files` | `get_ready_user_repo` | None | List indexed files | `app/api/repos.py:434-436` |
| `GET` | `/repos/{repo_id}/files/{path:path}` | `get_ready_user_repo` | None | File metadata, symbols, imports, imported_by | `app/api/repos.py:439-449` |
| `GET` | `/repos/{repo_id}/source/{path:path}` | `get_ready_user_repo` + `get_current_user` | None | On-demand GitHub source at commit SHA (500 KB max, redacted) | `app/api/repos.py:452-481` |
| `GET` | `/repos/{repo_id}/map` | `get_ready_user_repo` | None | Module map + NetworkX module dependency graph | `app/api/repos.py:484-504` |
| `GET` | `/repos/{repo_id}/explain` | `limit_read` + `get_ready_user_repo` | `read` (60/min) + `refresh` (5/hr) + `llm` on miss | File or symbol relationship summary + cached/LLM prose | `app/api/repos.py:507-523` |
| `GET` | `/repos/{repo_id}/symbols` | `get_ready_user_repo` | None | Search indexed symbols (`q`, `limit <= 100`) | `app/api/repos.py:526-529` |
| `POST` | `/repos/{repo_id}/search` | `get_ready_user_repo` + `limit_read` | `read` (60/min) | Hybrid pgvector + Postgres FTS search (no LLM) | `app/api/repos.py:532-537` |
| `POST` | `/repos/{repo_id}/ask` | `get_ready_user_repo` + `limit_llm` | `llm` (10/min, 100/hr) | Non-streaming impact or RAG Q&A | `app/api/repos.py:540-557` |
| `POST` | `/repos/{repo_id}/ask/stream` | `get_ready_user_repo` + `limit_llm` | `llm` (10/min, 100/hr) | SSE streaming RAG Q&A / impact + DB persistence | `app/api/repos.py:170-382` |
| `GET` | `/repos/{repo_id}/conversations` | `get_ready_user_repo` | None | List owned conversations (`limit <= 100`, `offset`) | `app/api/repos.py:121-141` |
| `POST` | `/repos/{repo_id}/conversations` | `get_ready_user_repo` + `limit_write` | `write` (60/min) | Create or reuse latest empty conversation (`201`) | `app/api/repos.py:144-157` |
| `DELETE` | `/repos/{repo_id}/conversations/{conversation_id}` | `get_user_repo` + `limit_write` | `write` (60/min) | Delete owned conversation + messages (`204`, `409` if pending) | `app/api/repos.py:160-167` |
| `GET` | `/repos/{repo_id}/conversations/{conversation_id}/messages` | `get_ready_user_repo` | None | Paginated messages (`limit <= 200`, `offset`) | `app/api/repos.py:386-408` |
| `GET` | `/repos/{repo_id}/impact` | `limit_read` + `get_ready_user_repo` | `read` (60/min) + `llm` if `explain=true` | Reverse blast-radius traversal (`depth` 1..6) | `app/api/repos.py:563-589` |
| `GET` | `/repos/{repo_id}/history` | `get_ready_user_repo` + `get_current_user` | None | On-demand GitHub commit history + contributors (`limit <= 100`) | `app/api/history.py:14-82` |
| `POST` | `/repos/{repo_id}/issues/sync` | `get_user_repo` + `limit_index` | `index` (10/hr) | Enqueue GitHub beginner-issue sync (`202`) | `app/api/tasks.py:26-35` |
| `GET` | `/repos/{repo_id}/issues/sync` | `get_user_repo` | None | Poll issue sync status | `app/api/tasks.py:38-41` |
| `GET` | `/repos/{repo_id}/onboarding-tasks` | `get_ready_user_repo` + `limit_read` | `read` (60/min) + `llm` if `explain=true` | First-week plan (issues + fallback orientation tasks) | `app/api/tasks.py:44-61` |
| `PUT` | `/repos/{repo_id}/onboarding-tasks/{task_key}/progress` | `get_ready_user_repo` + `limit_write` | `write` (60/min) | Persist task status (`pending`/`in-progress`/`completed`) | `app/api/tasks.py:64-71` |

---

## 5. Frontend Architecture & API Mapping

### 5.1 Frontend Structure (`[SRC]` / `[CFG]`)
- **Framework & Tooling (`frontend/package.json`):** React `19.3.1`, React Router `7.18.5`, `@xyflow/react` `12.12.1`, `dagre` `0.8.5`, `lucide-react` `1.66.0`; Vite `8.3.5`, Vitest `5.1.2`, ESLint `10.13.0` (`Node 22.x`).
- **State & Auth (`frontend/src/context/AuthContext.jsx`, `frontend/src/components/RequireAuth.jsx`):**
  - `AuthProvider` calls `GET /auth/me` once on mount and listens for `window` `'auth:expired'` events dispatched by `api.js` on `401` responses (excluding `/auth/*`).
  - Browser `localStorage` is used only for UI state (`codeverse_last_repo_id` in `Sidebar.jsx:54`, `codeverse_editor_theme` in `ExplorerPage.jsx:102`, `cv-motion` in `useReducedMotion.js:3`). No tokens or secrets are stored in `localStorage`/`sessionStorage`.
- **Code Splitting & Accessibility (`frontend/src/App.jsx`, `styles/a11y.css`):**
  - Protected routes are lazy-loaded via `React.lazy` + `<Suspense fallback={<LoadingState />}>`.
  - `a11y.css` and `useReducedMotion.js` support OS `prefers-reduced-motion: reduce` and an in-app motion toggle (`data-motion="reduce"|"full"`).
- **NFT-Relevant Client Integration Findings (`[SRC]`):**
  1. **Silent error fallback in `getFileContent` (`api.js:338-357`):** Catches HTTP `403`/`413`/`429`/`5xx` on `/source/{path}` and falls back to `searchCode` or a placeholder comment string—masking errors unless inspected at network level.
  2. **Silent search catch in `QAPage.jsx` (`QAPage.jsx:182`):** `searchCode` failures clear results without user-facing error notification.
  3. **Unprotected SSE JSON parsing (`api.js:585-601`):** `askCodebaseQuestionStream` calls `JSON.parse(line.slice(6))` without a `try/catch`; proxy HTML error pages or truncated SSE frames throw an uncaught `SyntaxError`.
  4. **Fixed-interval polling (`ConnectRepoPage.jsx:225`, `OnboardingPage.jsx:31-32`):** Repository indexing polls every `1500 ms`; issue sync polls every `2000 ms` (up to `45` attempts), with no exponential backoff.
  5. **Sidebar route-change refetch (`Sidebar.jsx:41-47`):** `useEffect(..., [location.pathname])` calls `GET /repos` on every route transition inside `AppLayout`.
  6. **Known graph normalization defect (`frontend/tests/README.md:76-81`, `graphAdapter.js`):** Bare-array inputs to `normalizeGraphData` leave `rawEdges`/`rawStats` undefined and throw during iteration.
  7. **Report-only CSP (`nginx-security-headers.conf:7`, `vercel.json:11`):** Both send `Content-Security-Policy-Report-Only` (with `'unsafe-inline'` in `style-src`) instead of enforcing `Content-Security-Policy`.

### 5.2 Frontend-to-Backend API Mapping (`[SRC]`)

| Route | Page / Component | `api.js` Wrapper(s) | Backend Endpoint(s) |
|---|---|---|---|
| `/` | `LoginPage.jsx` | `getAuthConfig`, `loginWithGitHub` | `GET /auth/config`, `GET /auth/github/login` |
| `/auth/callback` | `AuthCallbackPage.jsx` | `getUserProfile` (via `AuthContext`) | `GET /auth/me` |
| Shell (`AppLayout`) | `Sidebar.jsx`, `Topbar.jsx` | `getRepositories`, `logout` | `GET /repos`, `POST /auth/logout` |
| `/dashboard` | `DashboardPage.jsx` | `getRepositories`, `getOnboardingTasks` | `GET /repos`, `GET /repos/{id}/onboarding-tasks` |
| `/connect` | `ConnectRepoPage.jsx` | `listGitHubRepos`, `connectRepository`, `getRepositoryById`, `reindexRepository` | `GET /github/repos`, `POST /repos`, `GET /repos/{id}`, `POST /repos/{id}/reindex` |
| `/repository/:repoId` | `RepoOverviewPage.jsx`, `AskQuestionsModal.jsx` | `getRepositoryById`, `reindexRepository`, `askCodebaseQuestion`, `searchCode` | `GET /repos/{id}`, `POST /repos/{id}/reindex`, `POST /repos/{id}/ask`, `POST /repos/{id}/search` |
| `/explorer/:repoId` | `ExplorerPage.jsx` | `getRepositoryById`, `getFileTree`, `getFileDetails`, `getFileContent`, `getImpactAnalysis`, `getFileExplanation`, `getSymbolExplanation` | `GET /repos/{id}`, `/files`, `/files/{path}`, `/source/{path}`, `/impact`, `/explain` |
| `/dependencies/:repoId` | `DependencyMapPage.jsx`, `CodebaseGraph.jsx` | `getRepositoryById`, `getDependencyGraph` | `GET /repos/{id}`, `GET /repos/{id}/map` |
| `/qa/:repoId` | `QAPage.jsx` | `getRepositoryById`, `getConversations`, `createConversation`, `getConversationMessages`, `deleteConversation`, `askCodebaseQuestionStream`, `searchCode` | `GET /repos/{id}`, `GET/POST/DELETE /repos/{id}/conversations*`, `POST /repos/{id}/ask/stream`, `POST /repos/{id}/search` |
| `/onboarding/:repoId` | `OnboardingPage.jsx` | `getRepositoryById`, `getOnboardingTasks`, `updateOnboardingTask`, `syncRepositoryIssues`, `getIssueSyncStatus` | `GET /repos/{id}`, `/onboarding-tasks`, `PUT .../progress`, `POST/GET .../issues/sync` |
| `/history/:repoId` | `HistoryPage.jsx` | `getRepositoryById`, `getFileTree`, `getRepositoryHistory` | `GET /repos/{id}`, `/files`, `/history` |
| `/settings` | `SettingsPage.jsx` | `getRepositories`, `reindexRepository`, `disconnectRepository`, `disconnectGitHub`, `logout` | `GET /repos`, `POST /repos/{id}/reindex`, `DELETE /repos/{id}`, `POST /auth/github/disconnect`, `POST /auth/logout` |

*(Note: `listGitHubBranches` in `api.js:281` maps to `GET /github/branches` and `checkHealth` in `api.js:116` maps to `GET /health`.)*

---

## 6. Database Architecture

Verified from `backend/app/models.py`, `backend/app/db/session.py`, `backend/app/core/config.py`, `backend/alembic/`, and `docker-compose.yml` (`[SRC]` / `[CFG]`):

- **Engine & Extension:** PostgreSQL 16 (`pgvector/pgvector:pg16` locally; Neon serverless Postgres in prod) with `CREATE EXTENSION IF NOT EXISTS vector` (`0001_initial.py:22`).
- **Schema (13 tables across 8 Alembic migrations `0001`–`0008`):**
  - `0001_initial`: `repositories`, `files`, `symbols`, `edges`, `chunks` (includes `Vector(384)` and persisted generated `TSVECTOR` with GIN index `ix_chunks_content_tsv`; no HNSW/IVFFlat ANN index—intentional exact filtered scan per `repo_id`).
  - `0002_users_and_ownership`: `users`, `repositories.owner_id` FK (`CASCADE`), unique indexes.
  - `0003_issues`: `issues`, `issue_syncs`.
  - `0004_explanations`: `explanations` cache table.
  - `0005_chunk_content_hash`: `chunks.content_hash` for embedding reuse on reindex.
  - `0006_task_progress`: `task_progress` per-user/repo/task state.
  - `0007_conversations`: `conversations`, `conversation_messages` (`pending`/`completed`/`failed`, JSONB `citations`).
  - `0008_session_version`: `users.session_version`.
  - Plus `alembic_version`.
- **Connection Mechanism:**
  - Async runtime (`app/db/session.py:6-14`): `create_async_engine(_s.database_url, pool_pre_ping=True, pool_size=5, max_overflow=2, pool_recycle=300, connect_args={"connect_timeout": 30})`.
  - `normalize_database_url` (`app/core/config.py:11-23`) converts `postgresql://`/`postgres://` to `postgresql+psycopg://` and forces `sslmode=require` on `*.neon.tech` hostnames.
  - Alembic (`alembic/env.py:20`): synchronous `create_engine(URL, poolclass=pool.NullPool)` reading `get_settings().database_url`.
- **Auto-Loading, Cleanup & Accidental Shared-DB Risks:**
  1. **Default DB is dev DB (`config.py:29`):** `Settings.database_url` defaults to `postgresql+psycopg://onboard:onboard@localhost:5432/onboard`.
  2. **Automatic `backend/.env` read (`config.py:27`):** `pydantic-settings` loads `backend/.env` automatically. Any NFT script invoking `app.*` or `alembic` without overriding `DATABASE_URL` will use whatever `backend/.env` defines.
  3. **Destructive test fixtures (`backend/tests/conftest.py:5,78-90`):** Uses `os.environ.setdefault("DATABASE_URL", ".../onboard_test")`, then executes `command.downgrade(cfg, "base")`, `command.upgrade(cfg, "head")`, and `TRUNCATE users, repositories RESTART IDENTITY CASCADE`. If `DATABASE_URL` is pre-set to a dev or prod DB, `pytest` destroys all data in it.
  4. **Local DB state:** `[ENV]` confirmed `.env` and `backend/.env` do not exist; `[UNK]` live PostgreSQL state could not be inspected because Docker Desktop is not running.

---

## 7. Docker Configuration Analysis

Verified from `docker-compose.yml`, `docker-compose.dev.yml`, `backend/Dockerfile`, and `frontend/Dockerfile` (`[CFG]`):

| Service | Image / Build | Host Ports | Network / Binding | Volumes | Healthcheck & Startup |
|---|---|---|---|---|---|
| `db` | `pgvector/pgvector:pg16` | `127.0.0.1:5432:5432` | Default Compose network | `pgdata:/var/lib/postgresql/data` | `pg_isready -U onboard` (3s x 20) |
| `migrate` | `./backend` | None | Default Compose network | None (reads `./backend/.env` if present) | Runs `alembic upgrade head`, `restart: "no"`, depends on `db` healthy |
| `api` | `./backend` (`python:3.12-slim-bookworm`, user `app`) | `127.0.0.1:8000:8000` (overridden by `docker-compose.yml` `DATABASE_URL=.../onboard`) | Default Compose network | Dev override mounts `./backend/app` and `./backend/ai_pipeline` | `urllib.request.urlopen('http://localhost:8000/health')`, depends on `migrate` completed |
| `web` | `./frontend` (`prod`: `nginx:1.27-alpine`; `dev`: `node:22-alpine`) | `${WEB_PORT:-5173}:80` | Default Compose network (not loopback-restricted) | Dev override mounts `./frontend:/app` + anon `/app/node_modules` | Depends on `api` healthy |

**Key Observations:**
- In `docker-compose.yml:15`, `x-app.environment.DATABASE_URL` explicitly overrides `DATABASE_URL` to `postgresql+psycopg://onboard:${POSTGRES_PASSWORD:-onboard}@db:5432/onboard`, protecting against accidental external DB writes inside Compose—but always writes to the shared `pgdata` volume.
- `frontend/Dockerfile` (`prod`) compiles `VITE_API_BASE_URL=/api` into `dist` and serves via Nginx with `proxy_buffering off` and `proxy_read_timeout 300s`.
- **Live Docker Daemon (`[ENV]`/`[UNK]`):** `docker ps -a`, `docker volume ls`, and `docker network ls` failed (`open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified`). Existing Docker containers/volumes on disk are **NOT VERIFIED**.

---

## 8. NFT Workspace Inventory & Script-by-Script Safety Review

### 8.1 `nft/` Workspace Inventory (`[ENV]`)
- `nft/README.md` — Created during workspace setup (directory overview).
- `nft/results/initial-audit.md` — This audit report (only permitted write during audit).
- Empty subdirectories (`15`): `compatibility/`, `config/`, `evidence/`, `gui/`, `load/`, `performance/`, `reports/`, `scripts/`, `security/`, `server/`, `stress/`, `test_cases/`, `usability/`, `volume/`.
- **Missing expected artifacts:** Complete non-functional testing plan (`test_plan.md` now added in Section 8.3 of this assignment) and `nft-test-kit` scripts (**0 scripts exist in `nft/scripts/`**).

### 8.2 Script-by-Script Safety Review
No executable scripts exist inside `nft/scripts/` on the active branch (`[ENV]`).  
However, three historical `k6` scripts exist on remote branch `origin/test/performance-testing` under `testing-results/` (`[SRC]` via read-only `git show`). Reviewed here for safety before any potential migration:

| Criterion | `testing-results/load/connectivity-check.js` (`origin/test/performance-testing`) | `testing-results/performance-baseline.js` (`origin/test/performance-testing`) | `testing-results/load/load-test.js` (`origin/test/performance-testing`) |
|---|---|---|---|
| 1. Purpose | 1 VU, 10s connectivity check | 5 VUs, 30s baseline benchmark | Ramping load test (10 -> 25 -> 50 VUs, 4m30s) |
| 2. Dependencies | `k6` (`k6/http`, `k6`) | `k6` (`k6/http`, `k6`) | `k6` (`k6/http`, `k6`) |
| 3. Commands executed | HTTP `GET` to `/health`, `/ready`, `/auth/config` | HTTP `GET` to `/health`, `/ready`, `/auth/config` | HTTP `GET` to `/health`, `/ready`, `/auth/config` |
| 4. Files/services accessed | API service only | API service only | API + DB (`/ready` executes `SELECT 1`) |
| 5. Database targets | None directly (`/ready` hits API's configured DB) | None directly (`/ready` hits API's configured DB) | None directly (`/ready` hits API's configured DB) |
| 6. External network | None (local Docker/host DNS) | None unless `BASE_URL` overridden | None (hardcoded `http://api:8000`) |
| 7. Can access prod? | **NO** (hardcoded `http://api:8000`) | **YES if `BASE_URL` is set to Render/Vercel** (no URL allowlist guard) | **NO** (hardcoded `http://api:8000`) |
| 8. Modify/delete data? | **NO** (read-only `GET`) | **NO** (read-only `GET`) | **NO** (read-only `GET`), though 50 VUs x `/ready` loads DB pool (`pool_size=5+2`) |
| 9. Safe to execute? | **Conditional** — only inside isolated NFT Docker network | **Conditional** — add local-only URL guard (`localhost`/`127.0.0.1`/`nft-api`) first | **Conditional** — only against isolated NFT container stack |
| 10. Missing config/impl | No authenticated/write/search/SSE flows; assumes `api:8000` DNS | No URL allowlist validation; hardcoded `host.docker.internal:8000` fallback | No URL configurability, no auth/DB/AI flows, assumes dev Compose DNS |

---

## 9. NFT Docker Isolation Assessment

Evaluation against all 13 isolation criteria (`[CFG]` / `[ENV]`):

| Isolation Criterion | Current State | Verification | Required Remediation |
|---|---|---|---|
| Separate Docker Compose project | **Missing** | `[CFG]` | Run NFT stack with `-p codeverse-nft` and dedicated `nft/config/docker-compose.nft.yml` |
| Separate container names | **Missing** | `[CFG]` | Name containers `nft-db`, `nft-migrate`, `nft-api`, `nft-web` |
| Separate Docker network | **Missing** | `[CFG]` | Define dedicated bridge network `nft-net` |
| Separate database container | **Missing** | `[CFG]` | Dedicated `pgvector/pgvector:pg16` container `nft-db` |
| Separate database name | **Missing** | `[CFG]` | Set `POSTGRES_DB=onboard_nft` (not `onboard` or `onboard_test`) |
| Separate database credentials | **Missing** | `[CFG]` | Use dedicated non-prod user/password (e.g. `nft_user` / synthetic throwaway password) |
| Separate persistent volume | **Missing** | `[CFG]` | Use dedicated disposable volume `nft_pgdata` (never `pgdata`) |
| Separate host ports | **Missing** | `[CFG]` | Map non-conflicting ports (e.g. DB `5433`, API `8001`, Web `5174`) |
| Explicit local-only service binding | **Partial** (`db`/`api` loopback; `web` is `0.0.0.0` in root Compose) | `[CFG]` | Bind ALL NFT host ports to `127.0.0.1:...` (`127.0.0.1:5433:5432`, `127.0.0.1:8001:8000`, `127.0.0.1:5174:80`) |
| No shared dev DB volume | **Not enforced** (no NFT Compose) | `[CFG]` | Strictly isolate via `nft_pgdata` + `docker compose -p codeverse-nft` |
| No production connection strings | **Verified locally** (no `.env` present), **Unenforced in Compose** | `[ENV]`/`[CFG]` | Pin `DATABASE_URL` in `nft` Compose directly; do NOT mount `backend/.env` |
| No fallback to prod credentials | **Verified** (`config.py` defaults are empty strings for OAuth/LLM/CF) | `[SRC]` | Never pass `backend/.env` into NFT containers; use explicit `nft/config/nft.env` |
| No accidental connection to app DB | **Risk exists** if `app.*` run outside Compose | `[SRC]` | Always pass explicit `DATABASE_URL` pointing to `127.0.0.1:5433/onboard_nft` |

---

## 10. Production Safety Audit

| Target / Service | Exposure Mechanism & Source Location | Risk Level | Mitigation Required |
|---|---|---|---|
| **Render Backend** (`onboarding-companion.onrender.com`) | Hardcoded in `frontend/vercel.json:4` and `DEPLOYMENT.md:21`. Any `BASE_URL` typo or Vercel test targets live Render. | **Critical** | Enforce strict target-URL validation in every NFT runner (`localhost` / `127.0.0.1` / `nft-*` only); abort on any `*.onrender.com` / `*.vercel.app` host. |
| **Vercel Frontend** (`onboarding-companion-pearl.vercel.app`) | Documented in `DEPLOYMENT.md:20`. | **High** | Point Playwright/Lighthouse/ZAP strictly at `http://127.0.0.1:5174`. |
| **Neon Postgres** (`*.neon.tech`) | `backend/app/core/config.py:20` auto-enables `sslmode=require` for `neon.tech` and reads `backend/.env` automatically. | **Critical** | Do not mount `backend/.env` in NFT containers; override `DATABASE_URL` explicitly; add pre-flight check rejecting `neon.tech` hosts. |
| **GitHub API & Repos** (`api.github.com`, `github.com`) | Called by `app/services/github.py`, `history.py`, `issues.py`, and `ai_pipeline/repo.py` (`_check_github_size` + `git clone`). | **High** | Use `ALLOW_LOCAL_REPOS=true` with synthetic local Git repos for indexing volume/stress tests; mock GitHub OAuth & API endpoints or isolate with local HTTP mock server. |
| **Cloudflare Workers AI** (`api.cloudflare.com`) | `EMBED_BACKEND=cloudflare` is the default (`config.py:48`), capped at 10,000 neurons/day free tier. | **High** | Force `EMBED_BACKEND=hash` in all NFT configurations to eliminate external network calls and quota exhaustion. |
| **Gemini / LLM API** (`google_genai:gemini-3.6-flash`) | Called when `LLM_API_KEY` is non-empty (`runtime.py:10-16`). | **High** | Leave `LLM_API_KEY=""` for baseline/load/stress/volume/GUI or wire a local deterministic mock OpenAI/SSE stub so free-tier quotas and latency jitter do not corrupt NFT results. |
| **Secret Exposure in Logs/Evidence** | `backend/app/services/errors.py` & `secrets.py` already redact/hide raw secrets, but client HTTP dumps, HAR files, or browser traces can capture session cookies or synthetic tokens. | **Medium** | Use synthetic throwaway credentials (`NFT_TEST_ONLY`), sanitize/redact cookies and headers before saving `nft/evidence/` or `nft/results/`. |

---

## 11. Existing Testing Infrastructure & Git Branch Conflicts

### 11.1 Existing Functional & Unit Suites (Must Remain Untouched)
- **Backend (`backend/tests/` — `31` `test_*.py` files + `conftest.py`):** Covers API, auth, session revocation, GitHub revoke, clone security/env, Cloudflare embeddings, embedding pool/reuse, readiness, deployment verification, explain/limits, history, impact Q&A, issue sync, jobs, langchain, storage/progress limits, rate limiting, readme/secret security, and units. Requires live Postgres + pgvector. **Status: Not executed (`[ENV]`).**
- **Frontend (`frontend/tests/` — `5` files, `203` tests per `frontend/tests/README.md`):** Vitest (`environment: 'node'`) covering `api.js`, `adapters.js`, `github.js`, `graphAdapter.js`, `graphLayout.js` with mocked `fetch`/`window`. No DOM, React component, browser, or NFT checks. **Status: Not executed (`[ENV]`).**
- **CI (`.github/workflows/ci.yml`):** Runs backend pytest + ruff, frontend eslint + vitest coverage + vite build, backend Docker `/ready` smoke test, `pip-audit`, and `npm audit`.

### 11.2 Git Branch & Script Conflicts (`[ENV]`/`[SRC]` via read-only Git)
- `origin/test/performance-testing`: Contains `testing-results/` (outside `nft/`) with 3 `k6` scripts (`http://api:8000` / `http://host.docker.internal:8000`), `PERF-002.md`, `PERF-003-raw.json`, and diverged `frontend/src/**/__tests__/` files not on `main`. **Conflict:** Path violates `AGENTS.md` (`nft/` rule); target URLs assume default Compose network; scripts test only unauthenticated `/health`, `/ready`, `/auth/config`.
- `origin/test/ai-evaluation-and-testing`: Adds `backend/tests/test_ai_evaluation.py` and `docs/AI_EVALUATION_REPORT.md` (separate AI evaluation assignment).
- `origin/security/pr1-config-hardening` & `origin/test/frontend-whitebox-*`: Historical feature/test branches already partially merged or diverged from `main`.
- **Rule:** Do not merge/cherry-pick those branches; rebuild clean, isolated NFT scripts solely inside `nft/scripts/`.

---

## 12. Missing Dependencies & Configurations

Observed `[ENV]`:
1. **NFT Plan & Scripts:** No test plan existed before `nft/test_cases/test_plan.md`; `nft-test-kit` scripts are completely absent from `nft/scripts/`.
2. **NFT Docker & Env Config:** Missing `nft/config/docker-compose.nft.yml` and `nft/config/nft.env` (isolated DB, non-conflicting ports, `EMBED_BACKEND=hash`, `ALLOW_LOCAL_REPOS=true`).
3. **NFT Tooling in PATH:** `k6` (NOT FOUND), `jmeter` (NOT FOUND), `playwright` (NOT FOUND), `lighthouse` (NOT FOUND), `uv` (NOT FOUND).
4. **App Runtimes:** `backend/.venv` (missing), `frontend/node_modules` (missing), `frontend/dist` (missing), Docker Desktop daemon (stopped).
5. **Synthetic Fixtures & Auth Bypass/Seed Harness:** No NFT seed script exists yet inside `nft/scripts/` to generate deterministic synthetic Git repositories (small/medium/large) and signed test session cookies (`create_session_token`) without live GitHub OAuth.

---

## 13. Testing Feasibility Matrix (All 10 Categories)

| Category | Feasibility | Automation Level | Suitable Tools | Isolation & Mocking Needs | Primary Blockers Right Now |
|---|---|---|---|---|---|
| 1. Performance | **High** | **Fully automatable** (API + Lighthouse) | `k6`, Lighthouse CI, Playwright trace | Isolated NFT stack, `EMBED_BACKEND=hash`, stubbed LLM/GitHub | Docker daemon stopped; `k6`/`lighthouse` not installed; no seed data |
| 2. Load | **High** | **Fully automatable** | `k6` (or Locust/httpx) | Dedicated `nft-db`, synthetic test users, `RATE_LIMIT_ENABLED` profile toggling | Docker daemon stopped; `k6` not installed; rate limits (`60/min` read) require scoped profile |
| 3. Stress | **High** | **Fully automatable** | `k6` + `docker stats` | Dedicated Linux container stack (`MAX_CONCURRENT_INDEXING=1`, DB pool `5+2`) | Docker daemon stopped; `k6` not installed |
| 4. Volume | **High** | **Fully automatable** | Python generator + `k6`/Playwright | Disposable `nft_pgdata`, `ALLOW_LOCAL_REPOS=true`, synthetic multi-size repos (up to `5000` chunks / `200 MiB` clone limits) | Docker daemon stopped; synthetic repo generator not yet created |
| 5. Server | **High** | **Fully automatable** | `docker stats`, `psutil` / `/proc`, Python `httpx` | Linux container (required for `clone_worker` `RLIMIT_AS`/`RLIMIT_CPU` verification), isolated `nft-api` | Docker daemon stopped; Windows host cannot test Linux `rlimit` |
| 6. GUI | **High** | **Partially -> Fully automatable** | Playwright (Chromium/Firefox/WebKit) | Production frontend build (`nginx` on `127.0.0.1:5174`), seeded `nft-db` + mocked GitHub/LLM | `playwright` not installed; Docker stopped; test cookie seeder needed |
| 7. Reliability | **High** | **Partially automatable** | Playwright network interception, `docker stop nft-db` / `nft-api` restarts | Isolated NFT stack ONLY (must never stop dev DB), SSE stall/disconnect harness | Docker daemon stopped; fault-injection scripts not created |
| 8. Usability | **Medium** | **Partially automatable + Manual** | `@axe-core/playwright`, Lighthouse A11y + manual keyboard/screen-reader review | Production frontend build, seeded repositories, reduced-motion checks | `playwright` / `axe-core` not installed; requires human UX/AT review |
| 9. Compatibility | **Medium** | **Partially automatable + Manual** | Playwright (Chromium, Firefox, WebKit viewports) + real mobile/Safari manual check | Production frontend build at `127.0.0.1:5174` | `playwright` browsers not installed; Safari/macOS requires real device if not on Windows |
| 10. Security | **High (non-destructive)** | **Partially automatable + Manual** | Safe Python/Playwright checks, `pip-audit`, `npm audit`, OWASP ZAP baseline (passive/safe only) | Isolated NFT stack, 2 synthetic test users (`userA` vs `userB`) for IDOR/session tests; NO destructive fuzzing | Docker stopped; ZAP/`uv` not installed; strict non-destructive rule |

---

## 14. Risk Register (Critical / High / Medium / Low)

| Severity | ID | Risk | Source / Evidence | Mitigation |
|---|---|---|---|---|
| **Critical** | R-01 | **No isolated NFT Docker/DB setup exists** | `docker-compose.yml` (`pgdata`, ports `5432/8000/5173`), `config.py:29` (`[CFG]`/`[SRC]`) | Create `nft/config/docker-compose.nft.yml` with `-p codeverse-nft`, `nft_pgdata`, `onboard_nft`, loopback ports `5433/8001/5174`. |
| **Critical** | R-02 | **Live production endpoints in repo & Neon auto-TLS** | `frontend/vercel.json:4`, `DEPLOYMENT.md:20-22`, `config.py:20` (`[CFG]`/`[SRC]`) | Hardcode local-only target allowlist in all NFT scripts; reject `.onrender.com`, `.vercel.app`, `.neon.tech`. |
| **Critical** | R-03 | **`nft-test-kit` scripts missing from workspace** | `nft/scripts/` empty (`[ENV]`) | Author/import clean scripts inside `nft/scripts/` and audit each before execution. |
| **High** | R-04 | **Missing runtime dependencies & stopped Docker daemon** | `k6`, `playwright`, `lighthouse`, `uv` missing; Docker pipe closed (`[ENV]`) | Start Docker Desktop; run NFT runners in isolated containers or dedicated NFT environment. |
| **High** | R-05 | **External quota exhaustion (Cloudflare 10k neurons/day, Gemini, GitHub)** | `embeddings.py:82`, `config.py:42-55`, `github.py` (`[SRC]`) | Force `EMBED_BACKEND=hash`, `ALLOW_LOCAL_REPOS=true`, `LLM_API_KEY=""` (or local mock server). |
| **High** | R-06 | **`conftest.py` / Alembic destroys active `DATABASE_URL`** | `backend/tests/conftest.py:78-90` (`[SRC]`) | Never run `pytest` or `alembic downgrade` unless `DATABASE_URL` explicitly targets `onboard_nft` on port `5433`. |
| **Medium** | R-07 | **In-process rate limits & single-slot indexing skew load tests** | `ratelimit.py`, `jobs.py:59-61` (`[SRC]`) | Run separate test profiles: (1) limits enabled (verify `429`/`403`/`503`), (2) throughput capacity with isolated limits. |
| **Medium** | R-08 | **Frontend error masking & SSE JSON fragility affect GUI/reliability results** | `api.js:338-357,596`, `QAPage.jsx:182`, `Sidebar.jsx:41-47` (`[SRC]`) | Instrument network assertions in Playwright; log observed defects without editing `frontend/`. |
| **Medium** | R-09 | **Conflict with `origin/test/performance-testing` (`testing-results/`)** | `git ls-tree origin/test/performance-testing` (`[ENV]`/`[SRC]`) | Keep all NFT assets strictly inside `nft/` on `non-functional-testing`. |
| **Low** | R-10 | **Windows native execution skips Git `RLIMIT_AS`/`RLIMIT_CPU`** | `backend/ai_pipeline/clone_limits.py:70-73` (`[SRC]`) | Execute backend under Linux Docker container (`nft-api`). |
| **Low** | R-11 | **CSP header is `Report-Only` in Nginx & Vercel** | `nginx-security-headers.conf:7`, `vercel.json:11` (`[CFG]`) | Record as baseline security finding; verify no console CSP violations occur across pages. |

---

## 15. Unknowns Requiring Human Verification

1. **Docker Desktop & Local Postgres Volumes (`[UNK]`):** Whether any pre-existing containers or `pgdata` volumes exist locally could not be checked because the Docker Desktop daemon is stopped.
2. **External `nft-test-kit` Location (`[UNK]`):** The user prompt referenced `nft-test-kit` scripts, which are not present in this repository on `non-functional-testing`—clarification is needed on whether they exist externally or should be authored fresh in `nft/scripts/`.
3. **Approved Performance & Reliability SLAs (`[UNK]`):** At the time of the audit, target budgets (e.g., acceptable P95 latency per endpoint, LCP/INP/CLS limits, concurrent VU ceiling, max recovery time) had not been formally signed off. The [current test plan](../test_cases/test_plan.md) records proposed local baselines.
4. **LLM / GitHub Mocking vs. Controlled Sandbox Accounts (`[UNK]`):** Confirmation is needed on whether LLM Q&A streaming tests should use a local mock SSE server (recommended for repeatability and zero cost) or a dedicated test key with strict request caps.

---

## 16. Current Setup Status

| Area | Status | Notes |
|---|---|---|
| `AGENTS.md` & `nft/` directory layout | **READY** | Verified on disk; matches required folders |
| Read-only application & test audit | **COMPLETE** | Backend, frontend, DB, Docker, safety, and branches audited |
| Comprehensive NFT test plan | **CREATED** | See [nft/test_cases/test_plan.md](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/nft/test_cases/test_plan.md) |
| `nft-test-kit` scripts | **MISSING** | 0 scripts in `nft/scripts/` |
| Isolated NFT Docker & DB stack | **NOT CONFIGURED** | Pending user approval to create `nft/config/` Compose & env files |
| Test execution | **NOT RUN (0%)** | Blocked by audit boundary + stopped Docker daemon + missing tools |

---

## 17. Exact Recommended Next Steps

1. **Review & Approve Audit + Test Plan:** Review this audit, [nft/README.md](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/nft/README.md), and [nft/test_cases/test_plan.md](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/nft/test_cases/test_plan.md), and confirm target SLA thresholds and whether `nft-test-kit` scripts will be supplied or authored in `nft/scripts/`.
2. **Start Docker Desktop & Inspect Existing Volumes:** Start Docker Desktop and verify (`docker ps -a`, `docker volume ls`) that no conflicting containers/volumes exist before launching anything.
3. **Create Isolated NFT Docker Stack (`nft/config/`):** Author a standalone `docker-compose.nft.yml` (project `codeverse-nft`, bridge `nft-net`, disposable volume `nft_pgdata`, DB `onboard_nft`, loopback ports `127.0.0.1:5433/8001/5174`, `EMBED_BACKEND=hash`, `ALLOW_LOCAL_REPOS=true`).
4. **Provision NFT Tooling Without Touching App Files:** Install/run `k6`, `playwright`, `lighthouse`, and Python NFT helpers via isolated Docker containers or an isolated `nft/.venv` / `nft/` runner—never modifying `backend/pyproject.toml` or `frontend/package.json`.
5. **Create Synthetic Data & Session Seeder (`nft/scripts/`):** Build deterministic synthetic Git repos (small, medium, large/5,000-chunk) and a local test-user session cookie generator using `app.core.security.create_session_token` against `onboard_nft`.
6. **Execute Phased NFT Runs & Generate Final Deliverables:** Execute tests in phases (Server/Baseline -> Performance -> Load/Stress/Volume -> GUI/Usability/Compatibility -> Reliability/Safe Security), archiving raw outputs in `nft/evidence/` and `nft/results/`, then generating the final PDF, Excel, CSV, and interactive HTML dashboard in `nft/reports/`.

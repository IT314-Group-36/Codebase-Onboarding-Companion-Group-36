# Codebase Onboarding Companion: frontend

React single-page app ("RepoFox") for the Codebase Onboarding Companion. It talks to the FastAPI backend
to connect repositories, browse source files, view the dependency map,
ask questions about the code and run impact analysis.

## Tech stack

- React 19, Vite, JavaScript (JSX)
- React Router for pages
- React Flow (`@xyflow/react`) and dagre for the dependency graph
- lucide-react icons, plain CSS (design tokens in `src/styles/variables.css`)
- ESLint

## Pages

| Route | Page | Data source |
|---|---|---|
| `/` , `/auth/callback` | Sign in with GitHub | `GET /auth/config`, `/auth/github/login` (redirect), `GET /auth/me` |
| `/dashboard` | Dashboard | `GET /repos` |
| `/connect` | Connect repository (progress polling) | `POST /repos`, `GET /repos/{id}`, `POST /repos/{id}/reindex` |
| `/repository/:repoId` | Repository overview | `GET /repos/{id}` |
| `/explorer/:repoId` | File explorer (symbols, imports) | `GET /repos/{id}/files`, `/files/{path}`, `/symbols` |
| `/dependencies/:repoId` | Dependency map | `GET /repos/{id}/map`, `/impact` |
| `/qa/:repoId` | Ask questions | `/ask/stream`, `/search`, conversation list/create/messages/delete |
| `/feature-explorer/:repoId` | Saved feature walkthroughs | `/repos/{id}/feature-explorer` and its generation, step progress, and follow-up endpoints |
| `/onboarding/:repoId` | Tasks (ongoing AI, manual and GitHub tasks) | `GET`/`POST /repos/{id}/tasks`, `POST /repos/{id}/tasks/generate` (with the developer's description), `PATCH`/`DELETE /repos/{id}/tasks/{task_key}`, `PATCH /repos/{id}/tasks/{task_key}/checklist/{index}`, `POST`/`GET /repos/{id}/issues/sync` |
| `/history/:repoId` | Git History and changed files | `GET /repos/{id}/history`, `GET /repos/{id}/history/commits/{sha}/files` |
| `/settings` | Profile, repository and session settings | `GET /auth/me`, `POST /auth/logout`, `POST /auth/github/disconnect`, and repository reindex/removal |

## Project structure

```text
frontend/
├── src/
│   ├── components/   reusable UI (graph/, 3d/, buttons, cards, modals)
│   ├── context/      auth context
│   ├── layouts/      app shell (sidebar + topbar)
│   ├── pages/        one file per route
│   ├── services/     api.js (HTTP client), adapters.js (backend -> UI shape), per-feature wrappers
│   ├── styles/       global CSS and design tokens
│   └── utils/        helpers (toasts, GitHub URL and branch rules shared with the backend)
├── public/
├── tests/            Playwright browser specs and Vitest tests for services, utilities, and graphs
├── Dockerfile        dev stage (Vite) and prod stage (nginx)
├── nginx.conf        serves the build and proxies /api to the api container
├── vite.config.js
└── .env.example
```

## Prerequisites

- Node.js 22 (or 20.19+) and npm
- A running backend with GitHub sign-in configured (see the root README); the UI needs it for everything, including login

## Run locally

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. No `.env` file is needed: `VITE_API_BASE_URL` defaults to `/api`, and Vite proxies
`/api/*` to `http://localhost:8000` (the `/api` prefix is removed). Copy `.env.example` to `.env.local` only if you
want to change the API base URL.

Start the backend first, for example from the repository root: `docker compose up api`.

### GUI tests

From `frontend/` with Node 22:

```bash
npm ci
npx playwright install chromium
npm run test:browser
```

The Chromium suite runs in the existing **Frontend checks** CI job. It starts Vite and intercepts API requests,
so no backend, database, GitHub sign-in, or AI credentials are needed. It covers major user actions, loading,
failure and retry states, mobile layout, keyboard focus, and theme contrast. On a CI failure, the job uploads
the Playwright traces and failure context.

To run the same suite in Firefox and WebKit locally, use `npx playwright install firefox webkit` followed by
`npm run test:browser:cross`. On Linux, add `--with-deps` to the install command if browser system libraries
are missing. Use `npm run test:browser -- --headed` to watch a Chromium run.

| Coverage | Specs |
|---|---|
| Protected routes, sign-in and callback, session expiry, repository selection and indexing | [`account-connect.spec.js`](tests/browser/account-connect.spec.js) |
| Explorer citations, keyboard navigation, source fallback, editor preferences, workspace layout, and dependency map interactions | [`explorer-map.spec.js`](tests/browser/explorer-map.spec.js), [`explorer-workspace.spec.js`](tests/browser/explorer-workspace.spec.js) |
| Q&A streaming (including long Unicode answers), conversation initialization, follow-ups, clarification, retry, search, and chat deletion | [`qa.spec.js`](tests/browser/qa.spec.js), [`issue-82-conversation-init.spec.js`](tests/browser/issue-82-conversation-init.spec.js) |
| Walkthrough generation, progress, follow-ups and citations; code explanation fallback and retry | [`feature-explorer.spec.js`](tests/browser/feature-explorer.spec.js), [`issues-83-explanation.spec.js`](tests/browser/issues-83-explanation.spec.js) |
| Task creation and edits, failed saves, issue sync, guides, History filters, and Settings confirmations | [`tasks-history-settings.spec.js`](tests/browser/tasks-history-settings.spec.js), [`tasks-unified.spec.js`](tests/browser/tasks-unified.spec.js) |
| Narrow viewports, contrast, keyboard focus, editor palettes, and chart visibility | [`theme.spec.js`](tests/browser/theme.spec.js) |

The [specs](tests/browser/) define the exact assertions. These regressions do not verify live GitHub
OAuth, database persistence, or the full browser-to-backend stack, and they are not a comprehensive
visual or accessibility audit.

## Run with Docker

From the repository root:

```bash
docker compose up --build                                                  # production build served by nginx
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build  # hot reload (Vite in a container)
```

Both serve the app on http://localhost:5173 (change with `WEB_PORT`). In the container, nginx (or the Vite proxy in dev)
forwards `/api` to the `api` service, so the browser only ever talks to one origin.

## Scripts

Run from `frontend/`.

| Command | Description |
|---|---|
| `npm install` | Install dependencies |
| `npm run dev` | Start the Vite dev server |
| `npm run lint` | Run ESLint |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Preview the production build |

### White-box tests

Install the locked development dependencies with `npm ci` (Node 22).

| Command | Description |
|---|---|
| `npm test` | Run source-derived white-box unit tests once |
| `npm run test:watch` | Rerun tests while editing |
| `npm run test:coverage` | Generate terminal and HTML coverage reports in `coverage/` |

Vitest runs in Node and tests the API client, adapters, GitHub validation, dependency-graph algorithms,
and selected React components with mocks. These tests do not launch a browser or need a backend,
database, or credentials.

Coverage is explicitly scoped to five JavaScript modules listed in `vitest.config.js`; it is not
whole-frontend coverage. Minimums: 95% statements/lines/functions and 85% branches.
See [tests/README.md](tests/README.md) for the white-box coverage matrix and commands.

### Chat storage controls

**New chat** starts/reuses an empty conversation without deleting earlier history.
**Delete chat** asks for confirmation, then permanently deletes the current conversation and its
messages on the server. Quota errors are displayed as notifications; deletion is not reported as
failed merely because the server cannot allocate a replacement chat. Older oversized saved messages
are shown as marked bounded excerpts. The browser sends only the new question, conversation ID and
supported target hints; it does not construct or send earlier turns. The backend loads its own bounded
saved context. See `backend/README.md` for chat/progress caps and pagination.

## Backend connection

All requests go through `src/services/api.js`, which prepends `VITE_API_BASE_URL` and turns FastAPI errors into
readable messages (409 not ready, 422 invalid input, 502/503 LLM problems). `adapters.js` converts backend objects
into the shapes the pages expect (for example repo status `queued/indexing/ready/failed` becomes
`pending/analyzing/analyzed/error`).

Authentication: the browser is sent to `/api/auth/github/login`; the backend signs the user in with GitHub and keeps the
session in an HttpOnly cookie, so the frontend never sees a token. `AuthProvider` asks `GET /auth/me` who is signed in,
`RequireAuth` redirects to `/` when nobody is, and any API call that returns 401 signs the user out of the UI.
Always call the API through `/api` (same origin) so the cookie is sent.

### Code Explorer and appearance

The Explorer shows syntax-highlighted source code and extracted file details. The app uses a fixed light palette,
but the editor has its own theme picker. It defaults to GitHub Light and saves the selected editor theme in the browser.

The dependency map groups filters from the actual module paths, lets users switch between horizontal and vertical layouts,
reveals collapsed paths for search, and calculates cycle groups and graph depth from the returned edges. Git History pairs the
contributor commit-share breakdown with a donut chart and an activity graph grouped by day, week, or month for the sampled range.

Private repositories your GitHub account can access are cloned automatically; the token field on the connect page is
only for using different credentials.

Repository and task behavior:

- "Remove repository" asks for confirmation, then permanently deletes this user's indexed repository through the API.
- Manual tasks, generated tasks, and selected GitHub issues share a per-user, per-repository task list with saved progress.
- The repo picker lists the first pages GitHub returns (30 per page, "Load more" fetches the next) and filters them in the browser; a repo further down can be added with "Paste a URL".
- The Connect page indexes the repository's default branch.

## Before you submit changes

```bash
npm run lint
npm test
npm run build
```

All must pass.

---

**IT314 – Group 36** · Codebase Onboarding Companion

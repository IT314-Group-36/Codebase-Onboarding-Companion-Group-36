<p align="center">
  <img src="frontend/public/repofox-logo.png" alt="RepoFox logo" width="120">
</p>

<h1 align="center">RepoFox</h1>
<p align="center"><strong>Understand. Explore. Onboard.</strong></p>
<p align="center">A codebase onboarding companion for developers joining unfamiliar projects.</p>

<p align="center">
  <a href="https://onboarding-companion-pearl.vercel.app">Open RepoFox</a> ·
  <a href="#product-tour">Product tour</a> ·
  <a href="#quick-start-docker-whole-stack">Run locally</a> ·
  <a href="DEPLOYMENT.md">Deploy</a>
</p>

RepoFox turns a GitHub repository into an explorable workspace. Connect a repository to see how
its modules fit together, read and explain source at the indexed commit, and ask questions with source
citations. Use Feature Explorer to trace behavior across files, or build a task list for your first contribution.

![RepoFox home dashboard with onboarding steps, the active project, and task progress](docs/screenshots/dashboard.jpg)

## Contents

- [Product tour](#product-tour)
- [Architecture](#architecture)
- [Indexing and search pipeline](#indexing-and-search-pipeline)
- [Technology](#technology)
- [Repository layout](#repository-layout)
- [Quick start](#quick-start-docker-whole-stack)
- [Configuration](#configuration)
- [Security and data handling](#security-and-data-handling)
- [Current limitations](#current-limitations)
- [Tests and checks](#tests-and-checks)
- [Troubleshooting](#troubleshooting)
- [Documentation and team](#documentation-and-team)

## Product tour

The screenshots show the current React app running in Chromium with mocked API responses for the
fictional `sample-org/payments-service` repository. They show the UI, including sample AI output, without
using a real GitHub account, repository, or AI provider.

### 1. Sign in and connect a repository

Sign in with GitHub, then pick a public or private repository you can access or paste a GitHub URL.
The web app indexes the repository's default branch in the background and shows the current stage.

![RepoFox sign-in screen with the GitHub sign-in button](docs/screenshots/login.jpg)

![Repository picker with the sample payments-service repository selected](docs/screenshots/connect.jpg)

### 2. Review the project overview

See the detected languages and technologies, key files, entry points, architecture summary, and indexing
metrics before opening the code.

![Repository overview showing index metrics and an architecture summary](docs/screenshots/overview.jpg)

### 3. Read and explain source code

Browse the file tree and read syntax-highlighted source from the indexed commit. Open **Explain this file**
for a plain-English summary, or inspect technical details and change the editor palette.

![Code Explorer showing the payment service source and its explanation panel](docs/screenshots/explorer.jpg)

### 4. See how modules connect

Use the **Dependency Map** to search, expand branches, highlight module groups, and switch layouts. Select
a module to inspect it or jump to its source.

![Dependency Map showing how the payment service modules connect](docs/screenshots/dependencies.jpg)

### 5. Ask questions or search the code

**Codebase Q&A** streams answers with source citations and keeps recent context for follow-ups. Use the
**Code Search** tab to find matching source without a language-model key.

![Codebase Q&A showing an answer about duplicate charges and a linked source citation](docs/screenshots/qa.jpg)

### 6. Inspect the impact of a change

Run **Impact Analysis** from Code Explorer or ask an impact question in Q&A. The report follows static
dependencies to identify potentially affected symbols, files, and tests.

![Impact Analysis panel beside the payment service source](docs/screenshots/impact.jpg)

### 7. Trace a feature across files

Describe a feature in **Feature Explorer** to generate a walkthrough. Each step links to source and
distinguishes graph-verified relationships from inferred ones. Save your progress and ask follow-up
questions about individual steps.

![Feature Explorer showing a card-payment walkthrough with saved progress](docs/screenshots/feature.jpg)

### 8. Manage onboarding tasks

Add manual tasks, generate repository-specific tasks in batches of three, or bring synced GitHub issues
into your task list. Checklists and progress are saved per account and repository.

![Tasks page showing completion progress, task filters, and a manual task checklist](docs/screenshots/tasks.jpg)

### 9. Explore Git history

Browse recent commits, compare contributor activity, filter by a folder or file, and expand a commit to
see its changed files.

![Git History showing contributor share, commit activity, and recent changes](docs/screenshots/history.jpg)

### 10. Manage your account and repositories

In **Settings**, reindex connected repositories or remove their indexed data from RepoFox.
Disconnecting GitHub revokes the saved access token while keeping the RepoFox session active; signing
out ends the session.

![RepoFox Settings showing profile, repository, and account controls](docs/screenshots/settings.jpg)

## Architecture

```mermaid
flowchart LR
    Browser["Browser · React"] --> Proxy["Same-origin /api proxy"]
    Proxy --> API["FastAPI"]
    API --> Jobs["In-process indexing jobs"]
    API --> GitHub["GitHub · OAuth, source, history"]
    Jobs --> GitHub
    API <--> DB[("PostgreSQL · pgvector + full-text search")]
    Jobs --> DB
    Jobs --> Embeddings["Cloudflare Workers AI · embeddings"]
    API --> Embeddings
    API -.-> LLM["Optional LLM · Gemini via LangChain"]
    Jobs -.-> LLM
```

nginx, Vite, or Vercel forwards `/api` to the backend so the app can use a same-origin session cookie.
Registering a repository queues an indexing job, and the frontend polls `GET /repos/{id}` for progress.
The API runs the jobs itself; no Redis instance or separate worker is needed.

## Indexing and search pipeline

1. **Clone and scan.** Fetch the selected revision with a bounded shallow clone, skip sensitive files, and redact common secrets.
2. **Analyze.** Use tree-sitter for Python, JavaScript, JSX, TypeScript, and TSX. Build import and call graphs and split source into chunks with file paths and line ranges.
3. **Index.** Generate 384-dimensional embeddings with Cloudflare Workers AI and store the graph, chunks, and embeddings in PostgreSQL. Reindexing keeps the previous index readable until the replacement is ready.
4. **Retrieve.** Combine pgvector similarity with PostgreSQL full-text search. Use indexed source references for citations and static graph relationships for impact results.

## Technology

| Layer | Stack |
|---|---|
| Frontend | React 19, Vite 8, React Router, React Flow and dagre |
| Backend | Python 3.11+, FastAPI, SQLAlchemy, Alembic, `uv` |
| Code analysis | tree-sitter, NetworkX |
| Search and AI | PostgreSQL 16, pgvector, full-text search, Cloudflare Workers AI, optional Gemini via LangChain |
| Testing | pytest, Vitest, Playwright, k6, Lighthouse |
| Deployment | Docker Compose locally; Vercel, Render, and Neon in production |

## Repository layout

```
.
├── backend/                 FastAPI API + AI pipeline (details: backend/README.md)
│   ├── app/                 FastAPI app: api/, core/, db/, services/, models.py, schemas.py
│   ├── ai_pipeline/         parser, graph, chunker, embeddings, LLM chains (imported by app/)
│   ├── alembic/             database migrations
│   ├── tests/
│   ├── Dockerfile
│   ├── pyproject.toml, uv.lock
│   └── .env.example
├── frontend/                React + Vite app (details: frontend/README.md)
│   ├── Dockerfile           dev stage (Vite) and prod stage (nginx)
│   └── nginx.conf           serves the build and proxies /api to the api container
├── docs/screenshots/        RepoFox product tour screenshots
├── nft/                     Non-functional testing workspace
├── Testing_Reports/         Recorded testing reports
├── diagrams/                System and use case diagrams
├── Additional Documents/    Contribution, sprint, limitations, and design documents
├── Presenation/             Group presentation in PowerPoint and PDF
├── docker-compose.yml       db (pgvector), migrate, api, web
├── docker-compose.dev.yml   development overrides: hot reload for api and web
├── DEPLOYMENT.md            deploying to Neon + Render + Vercel (free tiers)
├── .env.example             optional compose settings (WEB_PORT)
└── .gitignore
```

## Security and data handling

- OAuth secrets, LLM keys, and generated session secrets belong in `backend/.env`. Keep this file local and out of commits; the tracked `.env.example` contains placeholders.
- GitHub credentials saved for sign-in are encrypted before storage. The browser uses an HttpOnly session cookie and does not receive the GitHub token.
- Indexing uses a temporary clone for analysis and removes it after indexing. The app stores derived metadata, graph relationships, chunks, and embeddings rather than a permanent copy of the whole repository.
- Source code shown in the Explorer is fetched on demand from the indexed GitHub commit. Sensitive files are excluded, and source responses are size-limited.
- Repository text is treated as untrusted input to LLM prompts. Returned paths and citations are checked against indexed repository data before they are shown.
- Indexing sends redacted chunks to Cloudflare for embeddings. When LLM features are enabled, the relevant
  repository context is sent to the configured LLM provider. Redaction is best-effort.

## Current limitations

- Impact results come from static import and call relationships. Dynamic dispatch, reflection, runtime-loaded dependencies, and some framework conventions may not be detected.
- Tree-sitter builds detailed code structure for Python, JavaScript, JSX, TypeScript, and TSX. Other file types can be searched as text but do not receive the same symbol and dependency analysis.
- Git history is fetched on demand in pages of 15 commits. The charts describe the returned sample
  rather than the project's full contribution history.
- Tasks are an ongoing per-user, per-repository list, rather than a fixed first-week plan. AI generation requires an LLM configuration and may depend on available repository analysis. GitHub issue suitability/ranking is heuristic; some issues may be unsuitable for beginners. The legacy orientation-task endpoint remains available for compatibility.
- Source display is limited to indexed, non-sensitive files and a maximum response size of 500 KB.

## Quick start (Docker, whole stack)

Requires Docker with Compose v2. The app signs users in with GitHub, so a one-time GitHub OAuth app is needed.

1. Create an OAuth app at <https://github.com/settings/developers> (New OAuth App):
   Homepage URL `http://localhost:5173`, Authorization callback URL `http://localhost:5173/api/auth/github/callback`.
   Note the Client ID and generate a Client secret.
2. Create `backend/.env` and generate the server secrets:

```bash
cp backend/.env.example backend/.env
docker compose run --rm api python -m app.core.security     # prints TOKEN_ENCRYPTION_KEY and SESSION_SECRET
```

3. Create a free Cloudflare account and copy your **Account ID** and an **API token** (dashboard -> AI -> Workers AI ->
   "Use REST API"). They power the embeddings; see "Cloudflare Workers AI embeddings" in [backend/README.md](backend/README.md).
4. Put `CF_ACCOUNT_ID`, `CF_API_TOKEN`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY` and
   `SESSION_SECRET` (and optionally your free `LLM_API_KEY`) in `backend/.env`, then start everything:

```bash
docker compose up --build
```

Clear the example `LLM_API_KEY` placeholder if you are running without an LLM key.

| What | URL |
|---|---|
| Web app | http://localhost:5173 (change the port with `WEB_PORT` in a root `.env`) |
| API docs (Swagger) | http://localhost:8000/docs (only with the development override, or `ENABLE_DOCS=true` in `backend/.env`; off by default) |

The compose credentials (`onboard` / `onboard`) and the default published database (`127.0.0.1:5432`) and API (`127.0.0.1:8000`) ports are for\
local development only. They are reachable from your own machine only, not from other devices on your network. Do not reuse them on a server.\
To change the database password set `POSTGRES_PASSWORD` in a root `.env`; it applies when the database volume is created\
(for an existing volume run `docker compose down -v`, which deletes local data).

The default embedding backend requires Cloudflare credentials to index repositories. Code Search can fall
back to PostgreSQL full-text search on an existing index if query embeddings are unavailable.
After editing `backend/.env` while the stack is running, apply it with `docker compose up -d --force-recreate`.

Stop with `Ctrl+C`. To also delete the database: `docker compose down -v`.

### Windows Command Prompt

From the project folder, create the backend environment file from the example, edit it with your GitHub OAuth values and generated secrets, then start Docker Compose:

```cmd
copy backend\.env.example backend\.env
docker compose up --build
```

Open the web app in a browser with `start http://localhost:5173`. To check service status from another Command Prompt window, run `docker compose ps`; to follow service logs, run `docker compose logs -f api web`. Stop the foreground stack with `Ctrl+C`.

## Development with hot reload

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build
```

Edits under `backend/app` and `backend/ai_pipeline` restart the api automatically, and frontend edits
appear through Vite HMR. The URLs are the same as above.

## Running without Docker (optional)

Run only the infrastructure in Docker, and the apps on your machine:

```bash
docker compose up db
cd backend && uv sync && uv run alembic upgrade head
uv run uvicorn app.main:app --reload          # terminal 1 (also runs the background jobs)
cd frontend && npm install && npm run dev     # terminal 2, http://localhost:5173
```

Vite proxies `/api` to `http://localhost:8000` in this mode. See the backend and frontend READMEs for details.

## Configuration

Backend settings live in `backend/.env` (see the table in [backend/README.md](backend/README.md#configuration)).
Never commit `.env` files; only `.env.example` files are tracked.

| Settings | Purpose |
|---|---|
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub OAuth and authorized repository access |
| `TOKEN_ENCRYPTION_KEY`, `SESSION_SECRET` | Encrypt saved GitHub credentials and sign the session cookie |
| `CF_ACCOUNT_ID`, `CF_API_TOKEN` or `CF_ACCOUNTS` | Cloudflare Workers AI embeddings; `CF_ACCOUNTS` accepts an ordered list for quota failover |
| `LLM_API_KEY` or `LLM_API_KEYS`, `LLM_MODEL` | Optional language-model configuration; `LLM_API_KEYS` supports ordered Gemini quota failover |

Without an LLM key, the dependency map, source browsing, Code Search, static impact analysis, Git History,
and manual tasks are still available. General Q&A, generated explanation prose, AI tasks, and feature
walkthrough generation require an LLM. Cloudflare embedding credentials are configured separately.

## Tests and checks

CI also builds and smoke-checks the production backend container and audits locked dependencies.
See [.github/CICD_SETUP.md](.github/CICD_SETUP.md) for required merge checks, Render CI gating,
and manual exact-revision production readiness verification.

```bash
cd backend && uv run pytest        # needs Postgres with pgvector; skipped otherwise
cd frontend && npm run lint && npm test && npm run build
```

- [Frontend unit tests](frontend/tests/README.md): run `npm run test:coverage` from `frontend/`
  for coverage of the scoped logic modules.
- [Frontend GUI tests](frontend/README.md#gui-tests): run the Playwright browser suite with API fixtures.
- [Non-functional tests](nft/README.md): run the smoke or full profile against a disposable stack.
- [Backend mutation testing](backend/mutation_testing/REPORT.md): see the method and before/after scores.

Recorded results are in [Testing_Reports/](Testing_Reports/). The
[functional and black-box report](Testing_Reports/FUNCTIONAL_TESTING_REPORT.pdf) notes that successful
end-to-end onboarding task retrieval, Q&A, and code search were blocked in the recorded environment.
The [acceptance report](Testing_Reports/Acceptance_Testing_Report.pdf) recommends conditional acceptance
and describes its response-data limitations in section 2.5.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| Port 5173, 8000 or 5432 already in use | Stop the other process, or set `WEB_PORT` or `DB_PORT` in the root `.env` for a web or database conflict. If the backend runs outside Docker, match its `DATABASE_URL` to the chosen `DB_PORT`. |
| `/ask` returns 503 | `LLM_API_KEY` is not set in `backend/.env` (restart the stack after adding it) |
| Login button says GitHub sign-in is not set up | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY` or `SESSION_SECRET` is missing or invalid in `backend/.env`; restart after editing. `http://localhost:8000/auth/config` shows the state |
| GitHub says "redirect_uri is not associated with this application" | The OAuth app's callback URL must be exactly `http://localhost:5173/api/auth/github/callback` (or your `GITHUB_REDIRECT_URI`) |
| Signed in but a private repo fails with "your account cannot access it" | Wrong URL or no access. For an organization repo, an org owner must approve the OAuth app (GitHub org settings, Third-party access) |
| A repo fails with "Sign in with GitHub again" | The saved token was revoked or the encryption key changed. Sign out and sign in again |
| Repos you indexed before login existed are missing | They have no owner yet: see "Repos indexed before login existed" in [backend/README.md](backend/README.md) |
| Indexing fails with "Could not clone the repo" | URL or branch is wrong, or the repo is private and your GitHub account cannot access it (see above) |
| Indexing fails with a Cloudflare error | Check `CF_ACCOUNT_ID` / `CF_API_TOKEN`; a message about the daily allowance means the free 10,000 neurons are used up until 00:00 UTC |
| Frontend cannot reach the backend | Check `docker compose ps`; the web container waits for a healthy api |
| Need a clean slate | `docker compose down -v` |

## Documentation and team

- [backend/README.md](backend/README.md): API, indexing pipeline, configuration, known limits
- [frontend/README.md](frontend/README.md): pages, services, scripts, running locally or in Docker
- [DEPLOYMENT.md](DEPLOYMENT.md): Vercel, Render, Neon, and production OAuth setup
- [Use case diagram](diagrams/Updated_Use_Case_Diagram_Final.pdf): user interactions across RepoFox
- [Additional project documents](Additional%20Documents/): contributions, limitations, UI/UX and system design, sprint details, and sprint diagrams
- Group presentation: [PowerPoint](Presenation/Group_36_ppt.pptx) and [PDF](Presenation/Group_36_presentation.pdf)

Built by **IT314 Software Engineering · Group 36 · DA-IICT**.

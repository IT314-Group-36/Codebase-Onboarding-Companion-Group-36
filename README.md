<h1 align="center">CODEVERSE</h1>

<h3 align="center">Codebase Onboarding Companion</h3>

<p align="center"><b>Connect a repository. Understand it. Ask it anything. Make your first contribution.</b></p>

<p align="center">
  <img alt="Python 3.11+" src="https://img.shields.io/badge/python-3.11%2B-3776AB?logo=python&logoColor=white">
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-backend-009688?logo=fastapi&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black">
  <img alt="Vite" src="https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white">
  <img alt="PostgreSQL 16 with pgvector" src="https://img.shields.io/badge/PostgreSQL%2016-pgvector-4169E1?logo=postgresql&logoColor=white">
  <img alt="LangChain" src="https://img.shields.io/badge/LangChain-1.x-1C3C3C">
  <img alt="Docker Compose" src="https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white">
</p>

<p align="center">
  <img src="docs/screenshots/dashboard.jpg" alt="CODEVERSE home dashboard" width="900">
</p>

---

Joining an unfamiliar codebase is slow. Developers spend days reading files in the wrong order, hunting for the code that
handles a feature, and guessing what a change might break.

**CODEVERSE** shortens that. Sign in with GitHub, pick a repository, and the platform clones it, parses it, builds import and
call graphs, indexes it for search, and writes plain-English explanations. You then explore the result through a web app:
a map of the project, a code explorer with explanations, grounded question answering with exact source citations,
change-impact analysis, end-to-end feature walkthroughs, Git history and a personal task list for a first contribution.

> **About the screenshots.** Every image in this document is the real frontend from this repository, captured against a
> fictional sample project (`sample-org/payments-service`) with mocked API data. No real repository or account is shown.

---

## Contents

- [Why CODEVERSE](#why-codeverse)
- [Product tour](#product-tour)
- [Core principles](#core-principles)
- [Architecture](#architecture)
- [How indexing works](#how-indexing-works)
- [Technology](#technology)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Works without an AI key](#works-without-an-ai-key)
- [Security and privacy](#security-and-privacy)
- [Known limitations](#known-limitations)
- [Testing and CI](#testing-and-ci)
- [Deployment](#deployment)
- [Documentation](#documentation)
- [Team](#team)

---

## Why CODEVERSE

| The onboarding problem | What CODEVERSE gives you |
|---|---|
| "I don't know where anything lives." | A searchable **dependency map** of modules, entry points and how they connect. |
| "What does this file even do?" | A **plain-English explanation** of any file or function, plus what it uses and what uses it. |
| "Where is the payment logic handled?" | **Grounded Q&A** that answers in prose and links to the exact source lines. |
| "What will break if I change this?" | **Impact analysis** that lists direct callers, indirect callers and affected tests. |
| "How does this feature work end to end?" | A **Feature Explorer** that traces a feature across frontend, API, services and database. |
| "What should I work on first?" | **Tasks**: AI-generated, manual and GitHub-issue tasks with checklists and saved progress. |

---

## Product tour

### 1. Sign in and connect a repository

Sign in with GitHub, then choose any repository you can access, public or private, and a branch. Indexing runs in the
background and the page shows live progress.

<p align="center">
  <img src="docs/screenshots/login.jpg" alt="Sign-in page" width="800">
</p>

<p align="center">
  <img src="docs/screenshots/connect.jpg" alt="Connect a repository page with a GitHub repository picker" width="800">
</p>

### 2. See the overview

A one-page report of the project: what it is, the languages and technologies found, how it is organised, how to run it,
and its key files and entry points.

<p align="center">
  <img src="docs/screenshots/overview.jpg" alt="Repository overview with statistics, language breakdown and architecture summary" width="800">
</p>

### 3. Explore the code with explanations

Browse the file tree and read syntax-highlighted source at the exact indexed commit. Choose **Explain this file** for a
plain-English summary, the key functions, and the files it uses and is used by.

<p align="center">
  <img src="docs/screenshots/explorer.jpg" alt="Code explorer with a plain-English explanation panel" width="800">
</p>

### 4. See how the parts connect

An interactive graph of modules and the imports between them. Search, filter by module, switch between horizontal and
vertical layouts, and open a details panel. The header reports the number of parts, links, dependency cycles and levels.

<p align="center">
  <img src="docs/screenshots/dependencies.jpg" alt="Dependency map showing modules and their imports" width="800">
</p>

### 5. Ask questions about the code

Ask in plain English. Answers stream in, remember the recent conversation and cite the exact file and line range. Every
citation is validated against the indexed repository before it is shown.

<p align="center">
  <img src="docs/screenshots/qa.jpg" alt="Q&A answer with validated citations" width="800">
</p>

### 6. Check what a change would break

Ask "What would break if I change `charge_card`?" or run **Impact Analysis** on a file. The report is computed from the
import and call graphs and groups results into directly affected, indirectly affected and tests that reach the target.

<p align="center">
  <img src="docs/screenshots/impact.jpg" alt="Change impact report" width="800">
</p>

### 7. Trace a feature end to end

Describe a feature, for example "How does a card payment get processed?", and receive a step-by-step walkthrough across
frontend, API route, backend service and database. Each step links to its source lines and is marked **verified** (found
in the call graph) or **inferred**. Mark steps complete and ask follow-up questions on any step.

<p align="center">
  <img src="docs/screenshots/feature.jpg" alt="Feature Explorer walkthrough with step detail" width="800">
</p>

### 8. Pick your first tasks

A persistent, per-repository task list. Generate three AI tasks at a time (one easy, one medium, one hard, each with a
1 to 7 day estimate and a checklist), add your own, or sync beginner-friendly GitHub issues. Progress is saved to your account.

<p align="center">
  <img src="docs/screenshots/tasks.jpg" alt="Task list with checklists and progress" width="800">
</p>

### 9. Read the project history

On-demand Git history with a contributor share chart, a commit activity graph and a timeline of recent changes, with
optional filtering by file or folder.

<p align="center">
  <img src="docs/screenshots/history.jpg" alt="Git history with contribution share and commit activity" width="800">
</p>

Account controls (hide repositories, disconnect GitHub, sign out) are on the **Settings** page.

---

## Core principles

- **Grounded, not guessed.** Relationships come from stored import and call graphs. The language model only writes prose
  around them, and any symbol or path it invents is dropped. Citations are validated against indexed data.
- **Honest about limits.** Every impact report is labelled *static analysis, not verified at runtime*. Missing AI
  configuration produces a clear message, not a fake answer.
- **Your data stays yours.** Each user sees only their own repositories (someone else's repository answers `404`).
  GitHub tokens are encrypted at rest and never reach the browser.
- **Works on free tiers.** Cloudflare Workers AI for embeddings, Gemini for language steps and Neon for the database,
  with built-in rate limits and storage quotas to protect them.
- **Never blocks the browser.** Cloning, parsing and embedding run as background jobs. The UI polls for progress.

---

## Architecture

```mermaid
flowchart LR
    U["👤 Developer"] --> W

    subgraph Web["🌐 Frontend · React + Vite"]
        W["Pages<br/>dashboard · explorer · map · Q&A<br/>feature explorer · tasks · history"]
        N["nginx / Vercel rewrite<br/>/api → backend"]
    end

    subgraph Core["⚙️ Backend · FastAPI"]
        API["REST API<br/>auth · repos · ask · impact · tasks"]
        JOB["Background jobs<br/>clone · parse · embed · summarise"]
        PIPE["ai_pipeline<br/>tree-sitter · NetworkX · chunker · LangChain"]
    end

    DB[("🗄️ PostgreSQL 16<br/>pgvector + full-text")]

    subgraph Ext["📡 External services"]
        GH["GitHub<br/>OAuth · clone · history"]
        CF["Cloudflare Workers AI<br/>bge-small embeddings"]
        LLM["Gemini via LangChain<br/>optional"]
    end

    W --> N --> API
    API <--> DB
    API --> JOB --> PIPE
    PIPE --> DB
    API --> GH
    JOB --> GH
    PIPE --> CF
    PIPE -. optional .-> LLM

    classDef web fill:#0F766E,stroke:#0F766E,color:#FFFFFF
    classDef core fill:#CCFBF1,stroke:#0F766E,color:#134E4A
    classDef data fill:#FEF3C7,stroke:#B45309,color:#78350F
    classDef ext fill:#F1F5F9,stroke:#64748B,color:#334155
    class W,N web
    class API,JOB,PIPE core
    class DB data
    class GH,CF,LLM ext
```

- The browser only talks to `/api`, which nginx (Docker) or a Vercel rewrite forwards to the backend, so the session
  cookie stays same-origin.
- Registering a repository returns immediately (`202`). A background job in the API process indexes it, and the UI polls
  `GET /repos/{id}` for status (`queued`, `indexing`, `ready`, `failed`) and the current stage.
- Jobs run inside the API process, so the app needs no Redis or separate worker and fits a single free host. A job cut off
  by a restart is marked failed at startup and can be re-indexed.

---

## How indexing works

```mermaid
flowchart LR
    A["GitHub repo<br/>+ branch"] --> B["Shallow clone<br/>size and time limits"]
    B --> C["Scan files<br/>skip symlinks<br/>and sensitive files"]
    C --> D["Redact secrets"]
    D --> E["tree-sitter parse<br/>Python · JS/JSX · TS/TSX"]
    E --> F["NetworkX graphs<br/>imports + calls"]
    F --> G["Symbol-aware chunks<br/>exact line ranges"]
    G --> H["Cloudflare embeddings<br/>384 dimensions"]
    H --> I[("PostgreSQL<br/>atomic swap")]
    I --> J["Module map +<br/>summary via LLM<br/>with fallback"]

    classDef step fill:#CCFBF1,stroke:#0F766E,color:#134E4A
    classDef store fill:#FEF3C7,stroke:#B45309,color:#78350F
    class A,B,C,D,E,F,G,H,J step
    class I store
```

Retrieval is **hybrid**: pgvector cosine similarity combined with PostgreSQL full-text search and fused with reciprocal
rank fusion. A re-index keeps the previous index readable until the replacement is ready, then swaps atomically.

---

## Technology

| Layer | Stack |
|---|---|
| Frontend | React 19, Vite, React Router 7, React Flow (`@xyflow/react`) with dagre layout, react-markdown with syntax highlighting, lucide-react, plain CSS design tokens |
| Backend | Python 3.11+, FastAPI, Uvicorn, SQLAlchemy 2 (async), Alembic, Pydantic v2, `uv` for dependencies |
| Code analysis | tree-sitter (Python, JavaScript, TypeScript), NetworkX import and call graphs |
| AI | LangChain 1.x with Google Gemini (optional), Cloudflare Workers AI `bge-small-en-v1.5` embeddings |
| Database | PostgreSQL 16 with pgvector and full-text search (Neon in the cloud, `pgvector/pgvector:pg16` locally) |
| Security | GitHub OAuth, Fernet-encrypted tokens, signed HttpOnly session cookies with server-side revocation, per-user rate limits |
| Delivery | Docker and Docker Compose, GitHub Actions, Render (API), Vercel (frontend), Neon (database) |
| Testing | pytest, Vitest, Playwright, k6 and Lighthouse for non-functional checks, mutation testing |

---

## Project structure

```text
Codebase-Onboarding-Companion-Group-36/
├── backend/                  FastAPI API and AI pipeline
│   ├── app/                  api/, core/, db/, services/, features/feature_explorer/
│   ├── ai_pipeline/          parser, graph, chunker, embeddings, LLM chains
│   ├── alembic/              database migrations
│   ├── tests/                pytest suite
│   └── pyproject.toml, uv.lock, Dockerfile, .env.example
├── frontend/                 React + Vite web client
│   ├── src/pages/            one file per route
│   ├── src/components/       graph/, 3d/, cards, modals, shared UI
│   ├── src/features/         feature-explorer/
│   ├── src/services/         API client and adapters
│   ├── tests/                Vitest unit tests and Playwright GUI tests
│   └── Dockerfile, nginx.conf, vercel.json
├── nft/                      non-functional tests: load, security, accessibility, Lighthouse
├── Testing_Reports/          PDF reports for each testing category
├── .github/workflows/        CI, non-functional testing, deployment verification
├── docker-compose.yml        db (pgvector), migrate, api, web
├── docker-compose.dev.yml    hot-reload overrides
└── DEPLOYMENT.md             Neon + Render + Vercel guide
```

---

## Getting started

### Prerequisites

- Docker with Compose v2
- A **GitHub OAuth app** (one-time, free)
- A free **Cloudflare** account for embeddings
- Optional: a free **Gemini** API key for explanations, Q&A and AI tasks

### 1. Create a GitHub OAuth app

At <https://github.com/settings/developers> choose **New OAuth App** and set:

| Field | Value |
|---|---|
| Homepage URL | `http://localhost:5173` |
| Authorization callback URL | `http://localhost:5173/api/auth/github/callback` |

Copy the **Client ID** and generate a **Client secret**.

### 2. Configure the backend

```bash
cp backend/.env.example backend/.env
docker compose run --rm api python -m app.core.security   # prints TOKEN_ENCRYPTION_KEY and SESSION_SECRET
```

In the Cloudflare dashboard open **AI → Workers AI → Use REST API** and copy your Account ID and an API token.
Then fill in `backend/.env`:

```bash
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
TOKEN_ENCRYPTION_KEY=...      # from the command above
SESSION_SECRET=...            # from the command above
CF_ACCOUNT_ID=...
CF_API_TOKEN=...
LLM_API_KEY=...               # optional
```

### 3. Start everything

```bash
docker compose up --build
```

| Service | URL |
|---|---|
| Web app | http://localhost:5173 |
| API docs (Swagger) | http://localhost:8000/docs (development override or `ENABLE_DOCS=true` only) |
| API liveness | http://localhost:8000/health |
| API readiness (database) | http://localhost:8000/ready |

Open the web app, choose **Continue with GitHub**, then **Connect a repo**. Stop with `Ctrl+C`; remove local data with
`docker compose down -v`.

> The compose database credentials (`onboard` / `onboard`) and the localhost-bound ports are for local development only.
> Never reuse them on a server.

### Development with hot reload

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build
```

Edits under `backend/app` and `backend/ai_pipeline` restart the API, and frontend edits appear through Vite HMR.

### Without Docker for the apps

Run only the database in Docker, and the apps on your machine:

```bash
docker compose up db
cd backend && uv sync && uv run alembic upgrade head
uv run uvicorn app.main:app --reload          # terminal 1
cd frontend && npm install && npm run dev     # terminal 2, http://localhost:5173
```

Requires Node.js 22 and [`uv`](https://docs.astral.sh/uv/). Vite proxies `/api` to `http://localhost:8000`.

### Windows Command Prompt

```cmd
copy backend\.env.example backend\.env
docker compose up --build
```

---

## Configuration

Backend settings live in `backend/.env`. Never commit it; only `.env.example` files are tracked. The most important
variables are below. The full list with defaults is in [backend/README.md](backend/README.md#configuration).

| Variable | Purpose |
|---|---|
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub OAuth app credentials (sign-in and private repositories) |
| `TOKEN_ENCRYPTION_KEY` | Fernet key that encrypts stored GitHub tokens (comma-separate keys to rotate) |
| `SESSION_SECRET` | Signs the session cookie; at least 32 characters |
| `CF_ACCOUNT_ID`, `CF_API_TOKEN` | Cloudflare Workers AI credentials, required for indexing and search |
| `LLM_API_KEY`, `LLM_MODEL` | Optional language-model key and `<provider>:<model>` name |
| `MAX_REPOS_PER_USER` | Repositories one account can keep (default 5) |
| `RATE_LIMIT_LLM_PER_MINUTE` | Per-user AI request budget (default 10) |
| `COOKIE_SECURE` | Set to `true` when serving over HTTPS |

---

## Works without an AI key

Indexing, the dependency map, the code explorer, search, relationship lists and impact analysis need **no** language-model key.

| Feature | Without `LLM_API_KEY` |
|---|---|
| Module map | A deterministic map built from the import graph |
| Repository summary | Skipped, with a warning |
| File and function explanations | Relationships ("uses X, used by Y") are returned; the prose is omitted |
| "What would break if I change X?" | Answered from the graphs |
| General Q&A, AI tasks, feature walkthroughs | Unavailable; the **Code Search** tab still works |
| Manual tasks | Fully available |

---

## Security and privacy

- **Authentication.** GitHub OAuth with a one-time `state` check. The session is a signed, `HttpOnly`, `SameSite=Lax`
  cookie. Logout raises a per-account session version, so a copied cookie stops working on every device.
- **Token handling.** GitHub tokens are encrypted with Fernet. Disconnecting GitHub revokes the token at GitHub before
  deleting it. A token is decrypted only inside the indexing job and never appears in logs, queues or API responses.
- **Safe cloning.** Only `https://github.com/<owner>/<repo>` URLs are accepted. Clones are shallow, checkout is deferred
  until size checks pass, and file count, bytes, time, CPU and memory are all capped. Symlinks are never followed.
- **Secret redaction.** Known token formats, secret assignments, credential-bearing URIs and authorisation headers are
  redacted before text is chunked, stored or sent to an AI provider. Redaction is best-effort, not a guarantee.
- **Untrusted repository text.** Prompts treat repository content as untrusted data, and returned paths and citations are
  validated before display.
- **No permanent copy.** The clone is deleted after indexing. Source shown in the Explorer is fetched on demand from the
  indexed commit, limited to non-sensitive files up to 500 KB.
- **Abuse protection.** Per-user rate limits, repository and job quotas, and global storage budgets protect the free
  tiers behind the app.
- **Security headers and request limits** are applied on the API and by nginx, and covered by tests.

Embeddings are produced by Cloudflare Workers AI, so chunk text is sent to Cloudflare. Consider this before indexing
private repositories.

---

## Known limitations

- Impact analysis follows static imports and calls. Dynamic dispatch, reflection, string imports and some framework
  conventions are not detected, and the UI says so.
- Full symbol and dependency analysis covers Python, JavaScript, JSX, TypeScript and TSX. Other file types are indexed as
  searchable text chunks only.
- Git history is fetched on demand and summarises a sample of recent commits, not a complete record.
- GitHub issue ranking for beginners is heuristic.
- Private-repository access uses GitHub's broad `repo` OAuth scope. The application only reads, but a GitHub App with
  per-repository installs would be the least-privilege upgrade.
- Webhook-triggered re-indexing is not built yet.
- Free hosting sleeps when idle, so the first request after a pause can take up to a minute. The client retries
  automatically and shows a "waking up" notice.

---

## Testing and CI

| Check | Command |
|---|---|
| Backend tests (needs PostgreSQL with pgvector) | `cd backend && uv run pytest` |
| Backend lint | `cd backend && uv run ruff check .` |
| Frontend lint, unit tests and build | `cd frontend && npm run lint && npm test && npm run build` |
| Frontend coverage | `cd frontend && npm run test:coverage` |
| GUI tests (Chromium, API mocked) | `cd frontend && npx playwright install chromium && npm run test:browser` |
| Cross-browser GUI tests | `cd frontend && npm run test:browser:cross` |
| Non-functional smoke profile | see [nft/README.md](nft/README.md) |

**Continuous integration** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs four jobs: backend checks,
frontend checks (including browser GUI tests), a production backend Docker smoke test, and dependency security audits.
A separate [non-functional testing workflow](.github/workflows/non-functional-testing.yml) runs a smoke profile on relevant
pull requests and the full profile weekly, and a [deployment verification workflow](.github/workflows/verify-deployment.yml)
checks the deployed backend's readiness and exact revision. Required merge checks are described in
[.github/CICD_SETUP.md](.github/CICD_SETUP.md).

The project's testing reports are in [`Testing_Reports/`](Testing_Reports/): backend, frontend white-box, GUI, acceptance,
mutation and non-functional testing.

---

## Deployment

| Component | Host | Notes |
|---|---|---|
| Frontend | Vercel | `frontend/vercel.json` forwards `/api/*` to the backend |
| Backend API | Render (Docker) | Health check at `/health`, readiness at `/ready` |
| Database | Neon | PostgreSQL 16 with pgvector |

The step-by-step guide, including OAuth setup for production and free-tier behaviour, is in
[DEPLOYMENT.md](DEPLOYMENT.md).

---

## Documentation

| Topic | Document |
|---|---|
| Backend API, indexing pipeline and every setting | [backend/README.md](backend/README.md) |
| Frontend pages, services and scripts | [frontend/README.md](frontend/README.md) |
| Deploying to Neon, Render and Vercel | [DEPLOYMENT.md](DEPLOYMENT.md) |
| CI/CD and required checks | [.github/CICD_SETUP.md](.github/CICD_SETUP.md) |
| Frontend testing guidance | [frontend/docs/testing/](frontend/docs/testing/README.md) |
| Non-functional testing | [nft/README.md](nft/README.md) |

---

## Team

Built by **IT314 Software Engineering, Group 36**, DA-IICT.

<p align="center"><sub>CODEVERSE · Understand any codebase in minutes.</sub></p>

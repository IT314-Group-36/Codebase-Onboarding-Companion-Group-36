# Codebase Onboarding Companion

Maps an unfamiliar repository, explains key files in plain English, answers questions about the code,
and shows what breaks when a function changes.

Point it at a GitHub repo and it clones it, parses the code, builds a dependency graph, embeds the code
for search, and (with an LLM key) writes a module map and summary. A React app lets you explore the result.

## Current status

| Feature | Status | Notes |
|---|---|---|
| Connect a GitHub repo, public or private | Done | Sign in with GitHub (OAuth); private repos your account can access are cloned with your saved, encrypted token. Connect page has a picker of your GitHub repos and a real branch dropdown (paste-a-URL and token fallback still work) |
| Map of modules and responsibilities | Done | Searchable, expandable dependency map with repository-aware module filters, horizontal/vertical layouts, accurate cycle/depth metrics, minimap, and a reopenable details inspector |
| Code Explorer and editor themes | Done | Browse file source and extracted symbols; the editor theme is saved in the browser |
| App appearance | Done | Fixed Lunexa-inspired light palette; the Code Explorer's editor palette can still be changed |
| Plain-English explanations | Done | Repo summary, module purposes, architecture paragraph, and per-file / per-function explanations (`/explain`) |
| Ask "where is the payment logic handled?" | Done | Answers stream, retain recent conversation context, and link to exact source lines at the indexed commit |
| "What would break if I change this function?" | Done | `/impact` plus plain-English impact questions in the Ask box |
| Git history and contribution activity | Done | On-demand GitHub history with a contributor-share donut, a commit activity chart, changed-file timeline, and folder/file filtering; counts describe the latest sampled commits |
| Continuous Tasks (AI, manual, GitHub issues) | Implemented; integration verification pending | The Tasks page preserves the original detailed cards, setup guidance, and issue context. Users can describe what they want to work on and generate 3 repository-specific AI tasks at a time (each batch has one easy, one medium and one hard task, every task with a 1-7 day estimate and a saved checklist), add/edit/delete manual tasks, sync GitHub issues, filter tasks, and track progress in PostgreSQL through `/repos/{id}/tasks`. The legacy `/onboarding-tasks` APIs are retained for compatibility. |

Repository deletion removes the
user's indexed data from the backend; GitHub disconnect revokes the saved token at GitHub and then forgets it, while retaining the RepoFox session; logout ends the session on the server, so a copied cookie stops working.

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
├── docker-compose.yml       db (pgvector), migrate, api, web
├── docker-compose.dev.yml   development overrides: hot reload for api and web
├── DEPLOYMENT.md            deploying to Neon + Render + Vercel (free tiers)
├── .env.example             optional compose settings (WEB_PORT)
└── .gitignore
```

## How the pieces fit

```
browser ──> web (nginx :5173) ──/api/*──> api (FastAPI :8000) ──> db (Postgres + pgvector)
                                              │
                                              └──> background jobs (in the API process): clone, parse, embed, LLM steps
```

The API returns immediately when you register a repo; a background job in the API process does the indexing and the UI polls
`GET /repos/{id}` for progress.

## Typical user workflow

1. **Sign in with GitHub.** The app uses OAuth so it can list repositories and read repositories the signed-in user can access.
2. **Choose a repository and branch.** Public repositories can be cloned anonymously; private repositories use the encrypted GitHub credential saved for the signed-in user.
3. **Wait for indexing.** A background job clones and analyzes the selected revision. The dashboard reports queued, indexing, ready, or failed status and the current processing stage.
4. **Explore the codebase.** Open the module map to see dependencies, or use the Code Explorer to browse source files and inspect extracted symbols and relationships.
5. **Ask grounded questions.** Ask Codebase Q&A for explanations and source references, or ask what may be affected by changing a function or file.
6. **Review project context.** Browse recent Git history and contribution activity, and use the onboarding task list as a starting point for a first contribution.

The indexing process is asynchronous so a long clone or embedding run does not hold the browser request open. The web client polls the repository status while the background job continues.

## Indexing and search pipeline

```text
GitHub repository + selected branch
              │
              ▼
      temporary shallow clone
              │
              ▼
       scan and redact files
              │
              ▼
    parse and build code graphs
       ├── import relationships
       └── function call relationships
              │
              ▼
  symbol-aware chunks and embeddings
              │
              ▼
 PostgreSQL + pgvector + full-text index
              │
              ├── dependency map and explanations
              ├── hybrid code search and cited Q&A
              └── change-impact analysis
```

The parser uses tree-sitter for Python, JavaScript, JSX, TypeScript, and TSX. It creates chunks around functions, methods, and classes so search results can retain file paths and line ranges. Embeddings come from Cloudflare Workers AI (`bge-small-en-v1.5`, 384 dimensions); PostgreSQL combines vector similarity with full-text search for retrieval.

The indexing job writes its results as a repository-scoped operation. A reindex keeps the previous readable index available until the replacement is ready, then swaps the data atomically. Background jobs run inside the API process (one repository is indexed at a time by default), while Postgres stores repository metadata, graph data, chunks, and vectors.

## Design choices

| Design choice | Why it is used |
|---|---|
| In-process background indexing | Repository cloning, parsing, and embedding can take longer than a normal web request. A background job lets the UI show progress, and running it inside the API process needs no Redis or separate worker, so the app fits one free host. A job cut off by a restart is marked failed at startup and can be re-indexed. |
| Cloudflare Workers AI embeddings | A hosted embedding model needs no model download and almost no RAM, so the app fits small free hosts, and the free daily allowance covers normal use. Chunk text is sent to Cloudflare, which matters for private repos. |
| Postgres, pgvector, and full-text search | One database stores application records and supports both semantic and lexical retrieval, filtered by repository. |
| Graph-backed dependency and impact views | Import and call relationships provide explicit paths that can be inspected alongside generated explanations. |
| Symbol-aware chunks with line metadata | Search answers and explanations can link back to the relevant file and source lines. |
| LLM fallback behavior | Graph summaries and structured impact data can still be returned when an LLM key is missing or a model call fails. |
| Repository-scoped indexing | Reindexing one repository does not clear another repository's vectors or search data. |

## Security and data handling

- OAuth secrets, LLM keys, and generated session secrets belong in `backend/.env`. Keep this file local and out of commits; the tracked `.env.example` contains placeholders.
- GitHub credentials saved for sign-in are encrypted before storage. The browser uses an HttpOnly session cookie and does not receive the GitHub token.
- Indexing uses a temporary clone for analysis and removes it after indexing. The app stores derived metadata, graph relationships, chunks, and embeddings rather than a permanent copy of the whole repository.
- Source code shown in the Explorer is fetched on demand from the indexed GitHub commit. Sensitive files are excluded, and source responses are size-limited.
- Repository text is treated as untrusted input to LLM prompts. Returned paths and citations are checked against indexed repository data before they are shown.

## Current limitations

- Impact results come from static import and call relationships. Dynamic dispatch, reflection, runtime-loaded dependencies, and some framework conventions may not be detected.
- Tree-sitter builds detailed code structure for Python, JavaScript, JSX, TypeScript, and TSX. Other file types can be searched as text but do not receive the same symbol and dependency analysis.
- Git history is fetched on demand and summarizes a sample of the latest 50 commits, rather than a complete long-term contribution record.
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

| What | URL |
|---|---|
| Web app | http://localhost:5173 (change the port with `WEB_PORT` in a root `.env`) |
| API docs (Swagger) | http://localhost:8000/docs (only with the development override, or `ENABLE_DOCS=true` in `backend/.env`; off by default) |

The compose credentials (`onboard` / `onboard`) and the default published database (`127.0.0.1:5432`) and API (`127.0.0.1:8000`) ports are for\
local development only. They are reachable from your own machine only, not from other devices on your network. Do not reuse them on a server.\
To change the database password set `POSTGRES_PASSWORD` in a root `.env`; it applies when the database volume is created\
(for an existing volume run `docker compose down -v`, which deletes local data).

Without the two `CF_` values, indexing and search fail with a clear error. After editing `backend/.env` while the stack is running, apply it with `docker compose up -d --force-recreate`.
Without `LLM_API_KEY`, AI task generation and LLM-dependent Q&A and explanations are unavailable. Manual task management remains available.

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

## Documentation

- [backend/README.md](backend/README.md): API, indexing pipeline, configuration, known limits
- [frontend/README.md](frontend/README.md): pages, services, scripts, running locally or in Docker

# Non-Functional Testing (NFT) Workspace — Codebase Onboarding Companion

This directory is the independent Non-Functional Testing (NFT) workspace for **Codebase Onboarding Companion (`CODEVERSE`)**, governed by [AGENTS.md](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/AGENTS.md). All NFT configurations, test cases, scripts, synthetic fixtures, raw evidence, execution results, and final reports live strictly inside `nft/` without modifying `backend/`, `frontend/`, `backend/tests/`, `frontend/tests/`, or root application configuration.

---

## 1. Project Purpose

Verify that the integrated React + FastAPI + PostgreSQL/`pgvector` application meets non-functional quality attributes (responsiveness, throughput, stability under peak/beyond-peak load, large-repository scaling, server resource bounds, UI/UX quality, fault recovery, cross-browser compatibility, and non-destructive security posture) using synthetic data in an isolated local environment.

This workspace consolidates and operationalizes the guidance in [frontend/docs/testing/NON_FUNCTIONAL_TESTING.md](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/frontend/docs/testing/NON_FUNCTIONAL_TESTING.md) while keeping white-box unit suites (`backend/tests/`, `frontend/tests/`) completely separate and untouched.

---

## 2. Testing Scope (10 Categories)

1. **Performance testing** — Page load (LCP, INP, CLS, bundle size) and single-user API latency baselines.
2. **Load testing** — Sustained expected concurrent read/search/navigation/SSE workloads.
3. **Stress testing** — Concurrency spikes, DB pool (`pool_size=5+2`) saturation, and single-slot indexing (`MAX_CONCURRENT_INDEXING=1`) queuing behavior.
4. **Volume testing** — Large synthetic Git repositories (up to `MAX_CHUNKS=5000`, `MAX_FILE_BYTES=200 KB`, `MAX_CLONE_BYTES=200 MiB`), large React Flow graphs, and long conversation histories (`MAX_MESSAGES_PER_CONVERSATION=100`).
5. **Server testing** — Container CPU/RAM footprint, `InProcessQueue` timeout/recovery, `/health` vs. `/ready` behavior, and Linux `clone_worker` `RLIMIT_AS`/`RLIMIT_CPU` enforcement.
6. **GUI testing** — Rendered React Flow graph interactions, Explorer tree/source rendering, polling progress UI, SSE token streaming, modals, and responsive viewports.
7. **Reliability testing** — Network drop/recovery, SSE stream interruption, DB container restart recovery (`/ready` -> `503` -> `200`), and startup `recover_interrupted_jobs()`.
8. **Usability testing** — Automated accessibility (`axe-core`, Lighthouse A11y), `prefers-reduced-motion` / `cv-motion` toggle, keyboard navigation, focus traps, and error clarity.
9. **Compatibility testing** — Desktop/mobile viewport and cross-browser rendering across Chromium, Firefox, and WebKit.
10. **Security testing (non-destructive only)** — Auth/session revocation (`session_version`), cross-user repository ownership (`404` boundary), secret redaction, sensitive file `403` blocks, security headers/CSP, and dependency lockfile audits.

---

## 3. Folder Structure

| Directory / File | Purpose |
|---|---|
| `nft/config/` | Isolated NFT Docker Compose files, loopback port bindings, `nft.env` templates, and threshold/target configs |
| `nft/test_cases/` | Master test plan ([test_plan.md](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/nft/test_cases/test_plan.md)) and structured test case specifications |
| `nft/performance/` | Single-user latency, Lighthouse, and bundle/rendering performance test definitions and summaries |
| `nft/load/` | Expected-concurrency `k6` load profiles and rate-limit/throughput artifacts |
| `nft/stress/` | Saturation, spike, and resource-limit stress test artifacts |
| `nft/volume/` | Large-repo, large-graph, and storage-budget (`STORAGE_BUDGET_BYTES`) test artifacts |
| `nft/server/` | Container resource telemetry (`docker stats`), health/readiness, and Linux `rlimit` verification artifacts |
| `nft/gui/` | Playwright rendered-UI performance, streaming, and state-transition artifacts |
| `nft/security/` | Non-destructive security header, ownership, session revocation, and secret-redaction checks |
| `nft/usability/` | Accessibility (`axe-core`), keyboard-only, reduced-motion, and UX heuristic evaluations |
| `nft/compatibility/` | Cross-browser and responsive viewport compatibility matrices |
| `nft/scripts/` | Standalone NFT test runners, synthetic Git repo generators, session cookie seeders, and report builders |
| `nft/evidence/` | Raw supporting artifacts: screenshots, browser traces, HARs (sanitized), container logs, `docker stats` snapshots |
| `nft/results/` | Raw and parsed execution metrics (JSON, CSV, JTL) and audit reports (e.g., [initial-audit.md](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/nft/results/initial-audit.md)) |
| `nft/reports/` | Final deliverables: PDF report, Excel workbook (`.xlsx`), consolidated CSV test results, and interactive HTML dashboard |

---

## 4. Tools and Their Purposes

*(Note: `[ENV]` read-only audit confirmed none of the NFT runners below are currently installed in the local PATH.)*

| Tool | Category Coverage | Purpose | Delivery Strategy |
|---|---|---|---|
| **Grafana k6** | Performance, Load, Stress, Volume | Scriptable HTTP & SSE API load generation with P50/P95/P99 latency and error-rate thresholds | Run via official `grafana/k6` Docker container on `nft-net` or host binary |
| **Playwright** | GUI, Performance, Reliability, Usability, Compatibility | Real-browser automation (Chromium, Firefox, WebKit), network fault injection, heap/long-task traces | Isolated runner inside `nft/` (do not modify `frontend/package.json`) |
| **Lighthouse / `@axe-core/playwright`** | Performance, Usability | Core Web Vitals (LCP, INP, CLS), bundle transfer size, and WCAG accessibility audits | Isolated CLI / Playwright integration |
| **Python (`httpx`, `psutil`, `openpyxl`, `reportlab`/`weasyprint`)** | Server, Volume, Security, Reporting | Synthetic repo generation, isolated DB seeding, safe auth/IDOR checks, `docker stats` capture, PDF/Excel/CSV/HTML generation | Isolated `nft/.venv` or NFT container (never modifies `backend/pyproject.toml`) |
| **OWASP ZAP (Baseline / Passive only)** | Security | Passive HTTP header, cookie-flag, and CORS inspection against local NFT frontend/API | Dockerized baseline scan only (active destructive scanning prohibited) |

---

## 5. Safe Execution Principles

1. **Zero Production Access:** Every script must enforce a strict URL/host allowlist (`127.0.0.1`, `localhost`, or `nft-*` Docker DNS). Requests to `*.onrender.com`, `*.vercel.app`, `*.neon.tech`, live `api.github.com`, live Gemini, or live Cloudflare Workers AI are prohibited unless explicitly authorized in writing.
2. **No Destructive Security Testing:** Never run SQL injection exploitation, destructive fuzzing, credential stuffing, or DoS attacks against shared or external hosts.
3. **Synthetic Data & Mocked External Providers:** Use `EMBED_BACKEND=hash`, `ALLOW_LOCAL_REPOS=true`, synthetic local Git repos, synthetic test user rows, and local mock LLM/GitHub stubs.
4. **No App Code or Existing Test Modifications:** Never edit `backend/`, `frontend/`, `backend/tests/`, `frontend/tests/`, `docker-compose.yml`, or dependency lockfiles without explicit user approval.
5. **Secret Hygiene:** Never commit `.env` files, real tokens, or raw session cookies; redact headers/tokens before storing traces in `nft/evidence/`.
6. **Honest Reporting:** Never fabricate metrics or mark unexecuted/blocked tests as passed. Distinguish application defects from environment/tooling issues.

---

## 6. Environment & Database Isolation Strategy

To eliminate collisions with local development (`docker-compose.yml` ports `5432`/`8000`/`5173` and volume `pgdata`) and production (`backend/.env` / Neon):

- **Dedicated Compose Project:** Always invoke Docker Compose with `-p codeverse-nft -f nft/config/docker-compose.nft.yml`.
- **Isolated Network & Containers:** Dedicated bridge network `nft-net` with containers `nft-db`, `nft-migrate`, `nft-api`, `nft-web`.
- **Disposable Database & Volume:**
  - Image: `pgvector/pgvector:pg16`
  - Database: `onboard_nft` (distinct from dev `onboard` and unit-test `onboard_test`)
  - Volume: `nft_pgdata` (disposable; pruned/recreated safely without affecting `pgdata`)
  - Credentials: Synthetic throwaway local credentials defined only in `nft/config/`
- **Loopback-Only Non-Conflicting Ports:**
  - `127.0.0.1:5433:5432` (`nft-db`)
  - `127.0.0.1:8001:8000` (`nft-api`)
  - `127.0.0.1:5174:80` (`nft-web`, built from `frontend/Dockerfile` `prod` target for representative UI performance)
- **Linux Container Requirement:** `backend/ai_pipeline/clone_limits.py` enforces `RLIMIT_AS` (`256 MiB`) and `RLIMIT_CPU` (`120s`) only when `sys.platform == "linux"`. All server/volume/stress tests must run `nft-api` inside Linux Docker containers, not natively on Windows.
- **No `backend/.env` Mounting:** `docker-compose.nft.yml` must NOT load `./backend/.env`, ensuring local or Neon secrets cannot leak into NFT runs.

---

## 7. Evidence, Results, and Reporting Workflow

1. **Before Execution:** Record target git SHA, container image tags, CPU/RAM limits, and test data sizes in `nft/config/`.
2. **During Execution:**
   - Save raw tool outputs (`k6` JSON summaries, Lighthouse JSON, Playwright traces, `docker stats` CSV, sanitized logs, screenshots) to `nft/evidence/<category>/`.
   - Save normalized per-case execution outputs (`status`, timings, percentiles, error counts, defect IDs) to `nft/results/`.
3. **Final Reporting (`AGENTS.md` Deliverables in `nft/reports/`):**
   - **Final PDF report** (`.pdf`)
   - **Excel workbook** (`.xlsx`)
   - **CSV test results** (`.csv`)
   - **Interactive HTML dashboard** (`.html`)
   Each deliverable must contain actual execution data, charts/graphs, test environment specs, test case IDs, pass/fail/blocked status, classified defects, and actionable recommendations.

---

## 8. Test Execution Status & Generated Deliverables

Execution Status: **COMPLETE** across all 10 Non-Functional Testing categories.
- Total Tests Executed: **34** (31 Passed, 3 Failed with documented non-functional defects)
- Raw Request Records Captured: **2,984** requests logged in raw CSVs
- Execution Target: Isolated `codeverse-nft` stack (`http://127.0.0.1:8001` backend, `http://127.0.0.1:5174` frontend, `onboard_nft` database)

### Reports Generated (in `nft/reports/`):
1. **Interactive HTML Dashboard**: [nft_dashboard.html](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/nft/reports/nft_dashboard.html) (22 KB) with interactive Chart.js status and latency graphs
2. **Consolidated PDF Report**: [nft_report.pdf](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/nft/reports/nft_report.pdf) (8 KB)
3. **Structured Excel Workbook**: [nft_workbook.xlsx](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/nft/reports/nft_workbook.xlsx) (95 KB) with Dashboard, Test Results, Raw Timings, and Classified Defects
4. **Consolidated CSV**: [nft_results.csv](file:///c:/Users/barot/Codebase-Onboarding-Companion-Group-36/nft/reports/nft_results.csv) (263 KB) with all test rows and raw telemetry

### Master Execution Runner:
```powershell
python nft/scripts/run_all_nft.py
```
This runs the isolated pipeline: stack check -> synthetic seeding (`seed_test_data.py`) -> baseline (`server_baseline.py`) -> load & stress (`load_test.py`) -> security (`security_checks.py`) -> additional suites (`additional_nft_suites.py`) -> report compilation (`generate_report.py`).

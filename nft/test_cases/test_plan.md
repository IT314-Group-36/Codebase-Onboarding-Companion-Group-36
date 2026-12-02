# Non-functional test plan

The thresholds below are **proposed local baselines**, not production SLAs. Confirm them with the project team before using a run for acceptance. Compare results from equivalent hosts and fixtures; the runner records the target revision, image IDs, host, Docker CPU and memory, and profile.

## Automated checks

| ID | Profile | Method and acceptance | Evidence |
|---|---|---|---|
| `SRV-01` | Smoke | Build the app, run migrations, check readiness SHA and `no-store`, verify a non-root API user, and sample container resource use. CPU/RAM samples are observational. | `summary.json` |
| `SEC-01/02` | Smoke | Verify a seeded session stops working after logout-all. For two distinct owners and indexed repos, verify anonymous `401`, owner `200`, and other user `404` on current repository endpoints. | `summary.json` |
| `SEC-03/04` | Smoke | Sensitive file source denied; docs disabled; verify direct API and Nginx security headers and current report-only CSP on the web response. | `summary.json` |
| `VOL-02` | Smoke | Search accepts a 500-character query, rejects 501 characters with `422`, and rejects a roughly 200 KB body with `413`. | `summary.json` |
| `LOAD-03` | Smoke | A fresh account makes sequential searches on the rate-limited search route: 60 successful requests, then `429` with a positive `Retry-After` of at most 60 seconds. | `summary.json` |
| `REL-03` | Smoke | Stop only the run's DB; readiness must go `200 → 503 → 200` with liveness still `200` during the outage. Allow up to 10 seconds to observe the outage after stopping and 30 seconds to recover after starting. | `summary.json` |
| `GUI-SMOKE` | Smoke | Chromium opens real login and authenticated dashboard through Nginx. | `playwright-smoke.json` |
| `VOL-01` | Full | Index a generated 2,100-file Git repository through the API and verify every source file is listed. Record indexing time. | `summary.json` |
| `LOAD-01/02` | Full | k6 runs 5 public VUs for 20 seconds, then 25 authenticated VUs for 30 seconds and 1 recovery VU for 10 seconds, with a one-second pause per iteration. One synthetic account owns the fixtures. With rate limits disabled for this phase, require 100% passing checks, HTTP error rate below 1%, p95 below 50 ms public and 500 ms per authenticated operation, recovery p95 below 500 ms, and at least 100 authenticated requests. No separate warm-up. | `k6-capacity.json` |
| `STRESS-01` | Full | Restart the API after the capacity trial to clear outstanding requests. k6 starts 5 read VUs and requests one large reindex while reads are active. Require p95 below 100 ms for health and 500 ms for the concurrent read scenario; indexed repo must return to `ready` within 90 seconds. | `k6-indexing.json` |
| `GUI/COMP/USE/REL` | Full | Playwright uses Chromium, Firefox, and WebKit to filter a large file tree, open and fit a large graph, check the mobile file drawer and viewport overflow, and verify the automatic retry of a disconnected Q&A request through the real deterministic impact-analysis SSE path. Chromium additionally runs axe on dashboard, Explorer, and Q&A; serious and critical violations fail the suite. | `playwright-browser.json` |
| `PERF-01` | Full | Lighthouse takes 3 cold login navigations with its default mobile lab profile. Require median LCP ≤ 2.5 s and CLS ≤ 0.1. Also record TBT and transfer bytes; TBT is not INP. | `lighthouse-summary.json` and 3 raw runs |
| `SEC-05` | Existing CI | `pip-audit` and `npm audit` audit the application dependency lockfiles. | Existing CI job logs |

## Manual and deferred coverage

| Area | Remaining evidence |
|---|---|
| Performance | Warm and authenticated route timings, field INP, repeat-navigation heap growth, and time to first streamed AI token. |
| Load and stress | Mixed write and streaming workloads, queue and pool saturation limits, and longer soak tests. |
| Volume and server resource bounds | Storage quota and clone-limit boundary matrix, Linux CPU/memory limits, and resource sampling during indexing. |
| Reliability | Recovery after API restart mid-job, disconnect mid-stream, and offline recovery during a write or poll. The automated Q&A case interrupts the first request before the stream starts. |
| Usability and compatibility | Manual keyboard, screen-reader, reduced-motion, and error-clarity review; axe on remaining screens; physical devices and native Safari if required. |
| Security | Deployment-specific TLS/HSTS, CSP review, and passive scan if required. Local HTTP results do not establish deployment security. |

Historical reports are kept separately. For a new report, identify the run revision and profile and retain the difference between failures, blocked checks, and coverage that has not been implemented.

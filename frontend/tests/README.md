# Frontend white-box testing

Vitest covers JavaScript logic and selected React components. This guide's coverage matrix describes
the five logic modules measured by V8. For real-browser tests, see the [Playwright GUI suite](../README.md#gui-tests).

## Setup and execution

Use Node 22. From `frontend/`, install the locked dependencies with `npm ci`.

| Command | Purpose |
|---|---|
| `npm test` | Run all white-box unit tests once |
| `npm run test:watch` | Rerun white-box tests during development |
| `npm run test:coverage` | Run instrumented tests and enforce scope-specific minimums |
| `npm test -- tests/services/api.paths.test.js` | Run one test file |
| `npm test -- -t "nested-data"` | Run matching test names |
| `npm run lint` | Static code check, not a test category |
| `npm run build` | Production compilation check, not a system/acceptance test |

Vitest runs in Node, which supplies `Event`, `EventTarget`, `Headers`, and text encoders/decoders.
Each API test substitutes `fetch`; tests never intentionally contact a backend.
Logic tests stub `window` where needed. Component tests under `src/` use mocks to inspect component
output and handlers.

## Centralized layout

```text
tests/
├── browser/           separate Playwright GUI suite (not part of Vitest)
├── graph/
│   └── graphAdapter.test.js
├── services/
│   ├── adapters.test.js
│   ├── api.test.js
│   ├── api.paths.test.js
│   └── managedTasks.test.js
├── utils/
│   ├── filePicker.test.js
│   └── github.test.js
├── setup.js
└── README.md
```

The unit test files import the implementation from `src/`. The shared setup restores spies, substituted
globals, and timers after each test.

## White-box design and traceability

Cases are selected by reading the implementation, not solely from external user requirements.

| Source module | Internal decisions exercised | Test evidence |
|---|---|---|
| `src/utils/github.js` | Regex acceptance/rejection, null/empty guards, URL normalization, compound branch-name guards | `utils/github.test.js` |
| `src/services/adapters.js` | Status switches; optional-field fallbacks; error-message categorization; file-tree creation/sorting; importance/complexity boundaries; task/user mappings | `services/adapters.test.js` |
| `src/services/api.js` | Request success/204/error branches; nested validation details; status fallbacks; exception causes; auth-event conditions; ID/path encoding; token/hint normalization | `services/api.test.js`, `services/api.paths.test.js` |
| `src/services/api.js` | Source fallback/filter/sort/join paths; missing response fields; explanation-refresh conditions; conversation/task/history wrapper defaults; SSE parsing and error exits | `services/api.test.js`, `services/api.paths.test.js` |
| `src/services/api.js` | Tasks helpers: list/add/edit/delete task requests; AI generation body (trimmed description, `null` when blank); checklist tick path/body; key encoding; 204 delete; error statuses surfaced | `services/managedTasks.test.js` |
| `src/components/graph/graphAdapter.js` | Node-type conditions/layer switches; nested payload selection; missing endpoint creation; adjacency/degree loops; root fallback; cycle termination; diamond/shared-dependency traversal | `graph/graphAdapter.test.js` |
| `src/components/graph/graphLayout.js` | Empty-input early return; orientation branches; coordinate transformation; nonmutation of input | `graph/graphAdapter.test.js` |

Graph tests examine plain arrays, maps, sets, and numerical positions. They do not render React Flow,
click graph controls, or verify visual layout. API wrapper tests inspect stub arguments and source-derived
branches; they do not prove server contracts, OAuth behavior, repository isolation, or integrated workflows.

## Coverage and limits

`vitest.config.js` names the five modules above explicitly, including them even if untested.
Coverage minimums are 95% statements, 85% branches, 95% functions, and 95% lines.
The HTML report is `coverage/index.html`; machine-readable totals are in `coverage/coverage-summary.json`.

Report measurements as **coverage of the white-box module scope**, never whole-frontend coverage.
Branch coverage does not prove all feasible paths, MC/DC, system correctness, UI usability, security,
performance, or mutation resistance. Never remove meaningful cases just to improve a percentage.

Historical Node 22 baseline: **203 tests in five files**. Scoped coverage: 99.42% statements,
90.12% branches, 100% functions, and 99.79% lines. These figures are measurements of the five
listed logic modules only, not evidence for any other testing assignment.

### Known uncovered source issue

`normalizeGraphData` has a bare-array input branch that assigns `rawNodes` but leaves `rawEdges`
undefined. Later edge iteration therefore throws rather than returning a model.
Decide whether to support or reject bare-array input explicitly and add a regression case for that behavior.

Review uncovered branches in the HTML report when conditions, defaults, or loops change.
Tests cover selected structural paths, not every combination of optional fields or every malformed external payload.

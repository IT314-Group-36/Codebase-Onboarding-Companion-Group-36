# Non-functional testing

Run these checks against a disposable local copy of Codebase Onboarding Companion. The runner builds the current checkout's backend and production frontend, creates synthetic users and Git repositories, and removes its own Compose containers and volumes afterward. It doesn't read the application `.env`, use a development database, or require GitHub or AI credentials.

## Run it

Install Git, Docker with Linux containers and Compose v2, `uv`, and Node.js 22.19 or later. Ports `8001` (API) and `5174` (web) must be free. No PostgreSQL port is published. No `.env` file is required; Compose accepts an optional `config/nft.env` based on the [example](config/nft.env.example).

From the repository root:

```sh
npm --prefix "nft - Copy" ci
```

Then, from `nft - Copy/`, install the browsers needed for the profile:

```sh
npx playwright install chromium
# For the full profile, install all three:
npx playwright install chromium firefox webkit
```

On Linux, add `--with-deps` to install browser system packages if needed. From the repository root, run:

```sh
uv run --no-project --python 3.12 --with-requirements "nft - Copy/scripts/requirements.txt" python "nft - Copy/scripts/run_all_nft.py" --profile smoke
```

Use `--profile full` for the large repository, load, indexing, cross-browser, axe, and Lighthouse checks as well. Use a clean checkout for reportable evidence; runs on dirty checkouts are explicitly labelled.

## Evidence and CI

Each run creates an ignored `artifacts/<UTC timestamp>/` directory. Start with `summary.json` for the commit SHA, dirty flag, image IDs, environment, and check results. Depending on the profile, the directory also contains Playwright JSON and failure screenshots, k6 JSON summaries, and 3 raw Lighthouse runs plus their medians. The runner returns a nonzero exit code for failures or blocked required checks. A browser trace or session file is not saved.

[GitHub Actions](../.github/workflows/non-functional-testing.yml) runs the smoke profile for relevant pull requests. It runs the full profile weekly and allows either profile to be started manually. The [existing CI workflow](../.github/workflows/ci.yml) separately runs dependency audits.

The committed `reports/`, `results/`, and `evidence/` directories are **historical**. The Nov 29, 2026 consolidated CSV records 29 passed, 4 failed, and 1 blocked checks. Use the new run artifacts for a new report; the runner does not produce a PDF.

See the [test plan](test_cases/test_plan.md) for thresholds, profile scope, and remaining manual or deferred cases.

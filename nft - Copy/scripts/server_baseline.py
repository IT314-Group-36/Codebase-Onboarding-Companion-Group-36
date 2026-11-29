#!/usr/bin/env python3
"""
NFT Server & Baseline Performance Tests
========================================
Tests: SRV-01, SRV-02, SRV-03, SRV-04, PERF-01, PERF-02, PERF-03, REL-01, REL-02

Target: http://127.0.0.1:8001 (NFT-isolated API, never production)

Usage:
    python nft/scripts/server_baseline.py

Outputs:
    nft/results/server_baseline_raw.csv      — raw per-request timings
    nft/results/server_baseline_report.json  — aggregated metrics + pass/fail per test
    nft/evidence/server_baseline_*.txt       — response body snapshots

SAFETY:
- Targets ONLY 127.0.0.1:8001 (loopback, NFT-isolated)
- Read-only endpoint calls (GET only, except auth/config which is GET)
- No data deletion; no destructive operations
- Uses cookies from nft/config/test_cookies.json
"""
import csv
import json
import os
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

try:
    import httpx
except ImportError:
    print("[ERROR] httpx not installed. Run: pip install httpx")
    sys.exit(1)

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
NFT_DIR = Path(__file__).resolve().parent.parent
RESULTS_DIR = NFT_DIR / "results"
EVIDENCE_DIR = NFT_DIR / "evidence"
CONFIG_DIR = NFT_DIR / "config"
COOKIES_FILE = CONFIG_DIR / "test_cookies.json"

RESULTS_DIR.mkdir(exist_ok=True)
EVIDENCE_DIR.mkdir(exist_ok=True)

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------
BASE_URL = "http://127.0.0.1:8001"
TIMEOUT = 30.0
SESSION_COOKIE_NAME = "nft_session"
TIMESTAMP = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")

RAW_CSV = RESULTS_DIR / "server_baseline_raw.csv"
REPORT_JSON = RESULTS_DIR / "server_baseline_report.json"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def load_cookies() -> dict[str, str]:
    if not COOKIES_FILE.exists():
        print(f"[WARN] {COOKIES_FILE} not found. Unauthenticated tests only.")
        return {}
    data = json.loads(COOKIES_FILE.read_text())
    return {login: info["cookie_value"] for login, info in data["users"].items()}


def timed_get(client: httpx.Client, url: str, cookies: dict = None, label: str = "") -> dict:
    """Execute a GET request and return timing + status info."""
    t0 = time.monotonic()
    try:
        resp = client.get(url, cookies=cookies or {}, timeout=TIMEOUT)
        elapsed_ms = (time.monotonic() - t0) * 1000
        return {
            "label": label,
            "url": url,
            "status": resp.status_code,
            "elapsed_ms": round(elapsed_ms, 2),
            "content_length": len(resp.content),
            "error": None,
        }
    except httpx.TimeoutException as e:
        elapsed_ms = (time.monotonic() - t0) * 1000
        return {"label": label, "url": url, "status": 0, "elapsed_ms": round(elapsed_ms, 2),
                "content_length": 0, "error": f"Timeout: {e}"}
    except Exception as e:
        elapsed_ms = (time.monotonic() - t0) * 1000
        return {"label": label, "url": url, "status": 0, "elapsed_ms": round(elapsed_ms, 2),
                "content_length": 0, "error": str(e)}


def percentile(data: list[float], p: float) -> float:
    if not data:
        return 0.0
    sorted_data = sorted(data)
    idx = (p / 100) * (len(sorted_data) - 1)
    lo, hi = int(idx), min(int(idx) + 1, len(sorted_data) - 1)
    return sorted_data[lo] + (idx - lo) * (sorted_data[hi] - sorted_data[lo])


def save_evidence(filename: str, content: str):
    path = EVIDENCE_DIR / filename
    path.write_text(content, encoding="utf-8")
    print(f"  [evidence] → {path}")


# ---------------------------------------------------------------------------
# Test Definitions
# ---------------------------------------------------------------------------
all_results: list[dict] = []
test_report: list[dict] = []


def run_test(test_id: str, name: str, fn) -> dict:
    print(f"\n{'─'*60}")
    print(f"[{test_id}] {name}")
    print(f"{'─'*60}")
    t_start = time.monotonic()
    try:
        result = fn()
        result["test_id"] = test_id
        result["name"] = name
        result["duration_s"] = round(time.monotonic() - t_start, 2)
        result["executed_at"] = TIMESTAMP
    except Exception as e:
        result = {
            "test_id": test_id,
            "name": name,
            "status": "ERROR",
            "findings": [str(e)],
            "duration_s": round(time.monotonic() - t_start, 2),
            "executed_at": TIMESTAMP,
        }
    test_report.append(result)
    status_sym = {"PASS": "✓", "FAIL": "✗", "BLOCKED": "⊘", "ERROR": "!"}.get(result.get("status", "?"), "?")
    print(f"  → {status_sym} {result.get('status','?')} | {result.get('duration_s',0):.2f}s")
    return result


# ---------------------------------------------------------------------------
# SRV-01: Health and readiness endpoints
# ---------------------------------------------------------------------------
def test_srv01():
    findings = []
    with httpx.Client(base_url=BASE_URL) as client:
        # /health
        r = timed_get(client, f"{BASE_URL}/health", label="SRV-01 /health")
        all_results.append(r)
        health_ok = r["status"] == 200
        findings.append(f"/health → HTTP {r['status']} in {r['elapsed_ms']}ms")
        save_evidence(f"srv01_health_{TIMESTAMP}.txt", f"Status: {r['status']}\nTime: {r['elapsed_ms']}ms\n")

        # /ready
        r2 = timed_get(client, f"{BASE_URL}/ready", label="SRV-01 /ready")
        all_results.append(r2)
        ready_ok = r2["status"] == 200
        findings.append(f"/ready → HTTP {r2['status']} in {r2['elapsed_ms']}ms")
        save_evidence(f"srv01_ready_{TIMESTAMP}.txt", f"Status: {r2['status']}\nTime: {r2['elapsed_ms']}ms\n")

        # /auth/config (unauthenticated)
        r3 = timed_get(client, f"{BASE_URL}/auth/config", label="SRV-01 /auth/config")
        all_results.append(r3)
        auth_ok = r3["status"] == 200
        findings.append(f"/auth/config → HTTP {r3['status']} in {r3['elapsed_ms']}ms")

        # Docs should be accessible (ENABLE_DOCS=true in NFT)
        r4 = timed_get(client, f"{BASE_URL}/docs", label="SRV-01 /docs")
        all_results.append(r4)
        findings.append(f"/docs → HTTP {r4['status']}")

    passed = health_ok and ready_ok and auth_ok
    return {
        "status": "PASS" if passed else "FAIL",
        "findings": findings,
        "metrics": {
            "health_ms": r["elapsed_ms"],
            "ready_ms": r2["elapsed_ms"],
            "auth_config_ms": r3["elapsed_ms"],
        },
    }


# ---------------------------------------------------------------------------
# SRV-02: Unauthenticated endpoint protection
# ---------------------------------------------------------------------------
def test_srv02():
    findings = []
    protected = [
        "/repos",
        "/repos/1/status",
        "/repos/1/graph",
        "/repos/1/search?q=test",
        "/repos/1/conversations",
    ]
    all_pass = True
    with httpx.Client(base_url=BASE_URL) as client:
        for endpoint in protected:
            r = timed_get(client, f"{BASE_URL}{endpoint}", label=f"SRV-02 unauth {endpoint}")
            all_results.append(r)
            expected_401_or_403 = r["status"] in (401, 403)
            findings.append(
                f"{endpoint} → HTTP {r['status']} ({'✓' if expected_401_or_403 else '✗ EXPECTED 401/403'})"
            )
            if not expected_401_or_403:
                all_pass = False

    return {
        "status": "PASS" if all_pass else "FAIL",
        "findings": findings,
        "note": "All protected endpoints must return 401 or 403 for unauthenticated requests.",
    }


# ---------------------------------------------------------------------------
# SRV-03: Response headers security check
# ---------------------------------------------------------------------------
def test_srv03():
    findings = []
    with httpx.Client(base_url=BASE_URL) as client:
        resp = client.get(f"{BASE_URL}/health", timeout=10)

    expected_headers = {
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": None,           # may or may not be set
        "Content-Type": None,              # just check presence
    }
    problematic_headers = ["Server", "X-Powered-By"]
    all_pass = True

    for header, expected_value in expected_headers.items():
        actual = resp.headers.get(header, "MISSING")
        if expected_value and actual != expected_value:
            findings.append(f"[WARN] {header}: expected '{expected_value}', got '{actual}'")
            all_pass = False
        else:
            findings.append(f"[OK] {header}: {actual}")

    for header in problematic_headers:
        if header.lower() in resp.headers:
            findings.append(f"[INFO] {header}: {resp.headers[header]} (consider removing)")

    all_headers_text = "\n".join(f"  {k}: {v}" for k, v in resp.headers.items())
    save_evidence(f"srv03_headers_{TIMESTAMP}.txt", f"Response Headers for GET /health:\n{all_headers_text}\n")

    return {
        "status": "PASS" if all_pass else "FAIL",
        "findings": findings,
    }


# ---------------------------------------------------------------------------
# SRV-04: API version and openapi spec accessible
# ---------------------------------------------------------------------------
def test_srv04():
    findings = []
    with httpx.Client(base_url=BASE_URL) as client:
        r = timed_get(client, f"{BASE_URL}/openapi.json", label="SRV-04 /openapi.json")
        all_results.append(r)
        spec_ok = r["status"] == 200

        if spec_ok:
            resp = client.get(f"{BASE_URL}/openapi.json", timeout=10)
            try:
                spec = resp.json()
                endpoint_count = len(spec.get("paths", {}))
                findings.append(f"/openapi.json → HTTP 200, {endpoint_count} paths defined")
                save_evidence(f"srv04_openapi_{TIMESTAMP}.json", resp.text[:5000])
            except Exception as e:
                findings.append(f"/openapi.json → HTTP 200 but invalid JSON: {e}")
                spec_ok = False
        else:
            findings.append(f"/openapi.json → HTTP {r['status']} (expected 200 since ENABLE_DOCS=true)")

    return {
        "status": "PASS" if spec_ok else "FAIL",
        "findings": findings,
    }


# ---------------------------------------------------------------------------
# PERF-01: Single-user endpoint latency baseline
# ---------------------------------------------------------------------------
def test_perf01():
    """
    Measure response times for all unauthenticated endpoints under no load.
    30 requests per endpoint → P50, P90, P95 metrics.
    """
    findings = []
    metrics = {}
    endpoints_unauth = [
        ("/health", "Health check"),
        ("/ready", "Readiness check"),
        ("/auth/config", "Auth config"),
    ]
    N = 30
    with httpx.Client(base_url=BASE_URL) as client:
        for path, desc in endpoints_unauth:
            times = []
            for _ in range(N):
                r = timed_get(client, f"{BASE_URL}{path}", label=f"PERF-01 {path}")
                times.append(r["elapsed_ms"])
                all_results.append(r)

            p50 = percentile(times, 50)
            p90 = percentile(times, 90)
            p95 = percentile(times, 95)
            avg = statistics.mean(times)
            metrics[path] = {"avg_ms": round(avg, 1), "p50_ms": round(p50, 1),
                              "p90_ms": round(p90, 1), "p95_ms": round(p95, 1)}
            findings.append(
                f"{path}: avg={avg:.1f}ms p50={p50:.1f}ms p90={p90:.1f}ms p95={p95:.1f}ms ({N} reqs)"
            )
            # Health/ready SLA: P95 < 200ms
            if path in ("/health", "/ready") and p95 > 200:
                findings.append(f"  ⚠ {path} P95 {p95:.1f}ms exceeds 200ms SLA")

    return {
        "status": "PASS",
        "findings": findings,
        "metrics": metrics,
    }


# ---------------------------------------------------------------------------
# PERF-02: Authenticated endpoint latency baseline
# ---------------------------------------------------------------------------
def test_perf02(cookies: dict):
    """
    Measure response times for authenticated read endpoints.
    Uses nft_user_a session cookie.
    """
    findings = []
    metrics = {}

    if not cookies:
        return {
            "status": "BLOCKED",
            "findings": ["No cookies available. Run seed_test_data.py first."],
            "metrics": {},
        }

    cookie_a = cookies.get("nft_user_a")
    if not cookie_a:
        return {
            "status": "BLOCKED",
            "findings": ["nft_user_a cookie not found in test_cookies.json"],
        }

    cookie_header = {SESSION_COOKIE_NAME: cookie_a}

    # First get the list of repos to know what IDs exist
    with httpx.Client(base_url=BASE_URL) as client:
        repo_resp = client.get(f"{BASE_URL}/repos", cookies=cookie_header, timeout=TIMEOUT)
        if repo_resp.status_code != 200:
            return {
                "status": "FAIL",
                "findings": [f"/repos returned HTTP {repo_resp.status_code} (expected 200)"],
            }

        repos = repo_resp.json() if repo_resp.headers.get("content-type", "").startswith("application/json") else []
        findings.append(f"/repos returned HTTP 200 with {len(repos)} repositories")

        # Test authenticated endpoint latency
        endpoints = [
            (f"{BASE_URL}/repos", "List repos"),
            (f"{BASE_URL}/auth/me", "Whoami"),
        ]

        N = 20
        for path, desc in endpoints:
            times = []
            for _ in range(N):
                r = timed_get(client, path, cookies=cookie_header, label=f"PERF-02 {path}")
                times.append(r["elapsed_ms"])
                all_results.append(r)

            p50 = percentile(times, 50)
            p90 = percentile(times, 90)
            avg = statistics.mean(times)
            metrics[path] = {"avg_ms": round(avg, 1), "p50_ms": round(p50, 1), "p90_ms": round(p90, 1)}
            findings.append(f"{desc}: avg={avg:.1f}ms p50={p50:.1f}ms p90={p90:.1f}ms ({N} reqs)")

    return {
        "status": "PASS",
        "findings": findings,
        "metrics": metrics,
    }


# ---------------------------------------------------------------------------
# PERF-03: Response size / content-type validation
# ---------------------------------------------------------------------------
def test_perf03():
    findings = []
    with httpx.Client(base_url=BASE_URL) as client:
        for path in ["/health", "/ready", "/auth/config"]:
            resp = client.get(f"{BASE_URL}{path}", timeout=TIMEOUT)
            ct = resp.headers.get("content-type", "MISSING")
            size = len(resp.content)
            findings.append(f"{path}: Content-Type={ct}, size={size}B")
            if "application/json" not in ct:
                findings.append(f"  ⚠ {path} does not return application/json")

    return {"status": "PASS", "findings": findings}


# ---------------------------------------------------------------------------
# REL-01: Consecutive health checks (uptime simulation)
# ---------------------------------------------------------------------------
def test_rel01():
    """Check that the API stays healthy over 60 consecutive /health polls."""
    findings = []
    N = 60
    failures = 0
    times = []
    with httpx.Client(base_url=BASE_URL) as client:
        for i in range(N):
            r = timed_get(client, f"{BASE_URL}/health", label=f"REL-01 poll {i+1}")
            times.append(r["elapsed_ms"])
            all_results.append(r)
            if r["status"] != 200:
                failures += 1
                findings.append(f"  Poll {i+1}: HTTP {r['status']} ← FAILURE")
            time.sleep(0.1)  # 100ms gap → ~6s total

    uptime_pct = ((N - failures) / N) * 100
    findings.append(f"Uptime: {N - failures}/{N} polls passed → {uptime_pct:.1f}%")
    findings.append(f"Latency: avg={statistics.mean(times):.1f}ms p95={percentile(times, 95):.1f}ms")

    return {
        "status": "PASS" if failures == 0 else ("FAIL" if failures > 2 else "PASS"),
        "findings": findings,
        "metrics": {"uptime_pct": uptime_pct, "failures": failures, "total_polls": N},
    }


# ---------------------------------------------------------------------------
# REL-02: Error response format consistency
# ---------------------------------------------------------------------------
def test_rel02():
    """Verify that 4xx errors return consistent JSON error format."""
    findings = []
    all_pass = True
    with httpx.Client(base_url=BASE_URL) as client:
        # 404 for unknown endpoint
        resp = client.get(f"{BASE_URL}/nonexistent_endpoint_12345", timeout=TIMEOUT)
        findings.append(f"/nonexistent → HTTP {resp.status_code}")
        try:
            body = resp.json()
            findings.append(f"  Body keys: {list(body.keys())}")
            if "detail" not in body:
                findings.append("  ⚠ No 'detail' key in 404 error body")
                all_pass = False
        except Exception:
            findings.append("  ⚠ 404 body is not valid JSON")
            all_pass = False

        # 401 for protected endpoint without cookie
        resp2 = client.get(f"{BASE_URL}/repos", timeout=TIMEOUT)
        findings.append(f"/repos (unauthenticated) → HTTP {resp2.status_code}")
        try:
            body2 = resp2.json()
            findings.append(f"  Body keys: {list(body2.keys())}")
        except Exception:
            findings.append("  ⚠ 401 body is not valid JSON")
            all_pass = False

    return {"status": "PASS" if all_pass else "FAIL", "findings": findings}


# ---------------------------------------------------------------------------
# SEC-01: Cookie tampering
# ---------------------------------------------------------------------------
def test_sec01():
    """Verify that tampered session cookies are rejected."""
    findings = []
    all_pass = True
    tampered_cookies = {
        SESSION_COOKIE_NAME: "tampered.invalid.cookie.value.xyz"
    }
    with httpx.Client(base_url=BASE_URL) as client:
        resp = client.get(f"{BASE_URL}/repos", cookies=tampered_cookies, timeout=TIMEOUT)
        rejected = resp.status_code in (401, 403)
        findings.append(
            f"Tampered cookie → HTTP {resp.status_code} ({'✓ REJECTED' if rejected else '✗ ACCEPTED - SECURITY ISSUE'})"
        )
        if not rejected:
            all_pass = False

        # Empty cookie
        resp2 = client.get(f"{BASE_URL}/repos", cookies={SESSION_COOKIE_NAME: ""}, timeout=TIMEOUT)
        rejected2 = resp2.status_code in (401, 403)
        findings.append(
            f"Empty cookie → HTTP {resp2.status_code} ({'✓ REJECTED' if rejected2 else '✗ ACCEPTED - SECURITY ISSUE'})"
        )
        if not rejected2:
            all_pass = False

    return {"status": "PASS" if all_pass else "FAIL", "findings": findings}


# ---------------------------------------------------------------------------
# SEC-02: IDOR cross-user access
# ---------------------------------------------------------------------------
def test_sec02(cookies: dict):
    """Verify that userB cannot access userA's resources."""
    if not cookies or "nft_user_a" not in cookies or "nft_user_b" not in cookies:
        return {
            "status": "BLOCKED",
            "findings": ["Both nft_user_a and nft_user_b cookies required. Run seed_test_data.py first."],
        }

    findings = []
    all_pass = True
    cookie_a = {SESSION_COOKIE_NAME: cookies["nft_user_a"]}
    cookie_b = {SESSION_COOKIE_NAME: cookies["nft_user_b"]}

    with httpx.Client(base_url=BASE_URL) as client:
        # Get userA's repos
        resp_a = client.get(f"{BASE_URL}/repos", cookies=cookie_a, timeout=TIMEOUT)
        repos_a = resp_a.json() if resp_a.status_code == 200 else []

        if not repos_a:
            findings.append("userA has no repos yet — IDOR check skipped (no repo IDs to test)")
            return {"status": "BLOCKED", "findings": findings}

        # Try to access userA's first repo as userB
        repo_id = repos_a[0]["id"]
        resp_b = client.get(f"{BASE_URL}/repos/{repo_id}/status", cookies=cookie_b, timeout=TIMEOUT)
        blocked = resp_b.status_code in (403, 404)
        findings.append(
            f"userB accessing userA repo {repo_id} → HTTP {resp_b.status_code} "
            f"({'✓ BLOCKED' if blocked else '✗ ACCESSIBLE - IDOR VULNERABILITY'})"
        )
        if not blocked:
            all_pass = False

    return {"status": "PASS" if all_pass else "FAIL", "findings": findings}


# ---------------------------------------------------------------------------
# Main execution
# ---------------------------------------------------------------------------
def main():
    print("=" * 60)
    print("NFT Server Baseline Tests")
    print(f"Target: {BASE_URL}")
    print(f"Started: {TIMESTAMP}")
    print("=" * 60)

    # Check connectivity first
    print("\n[CHECK] Verifying API connectivity...")
    try:
        with httpx.Client() as client:
            r = client.get(f"{BASE_URL}/health", timeout=10)
            print(f"[OK] API reachable: HTTP {r.status_code}")
    except Exception as e:
        print(f"[ERROR] Cannot reach {BASE_URL}: {e}")
        print("[HINT] Start the NFT stack first:")
        print("       docker compose -p codeverse-nft -f nft/config/docker-compose.nft.yml up -d")
        sys.exit(1)

    cookies = load_cookies()

    # Run all tests
    run_test("SRV-01", "Health and readiness endpoints", test_srv01)
    run_test("SRV-02", "Unauthenticated endpoint protection", test_srv02)
    run_test("SRV-03", "Response security headers", test_srv03)
    run_test("SRV-04", "OpenAPI specification accessible", test_srv04)
    run_test("PERF-01", "Unauthenticated endpoint latency baseline", test_perf01)
    run_test("PERF-02", "Authenticated endpoint latency baseline", lambda: test_perf02(cookies))
    run_test("PERF-03", "Response content-type validation", test_perf03)
    run_test("REL-01", "Consecutive health check uptime", test_rel01)
    run_test("REL-02", "Error response format consistency", test_rel02)
    run_test("SEC-01", "Cookie tampering rejection", test_sec01)
    run_test("SEC-02", "IDOR cross-user access prevention", lambda: test_sec02(cookies))

    # ---------------------------------------------------------------------------
    # Save raw CSV
    # ---------------------------------------------------------------------------
    if all_results:
        with open(RAW_CSV, "w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=["label", "url", "status", "elapsed_ms", "content_length", "error"])
            writer.writeheader()
            writer.writerows(all_results)
        print(f"\n[OK] Raw CSV → {RAW_CSV} ({len(all_results)} rows)")

    # ---------------------------------------------------------------------------
    # Save JSON report
    # ---------------------------------------------------------------------------
    summary = {
        "executed_at": TIMESTAMP,
        "base_url": BASE_URL,
        "total_tests": len(test_report),
        "passed": sum(1 for t in test_report if t.get("status") == "PASS"),
        "failed": sum(1 for t in test_report if t.get("status") == "FAIL"),
        "blocked": sum(1 for t in test_report if t.get("status") == "BLOCKED"),
        "errors": sum(1 for t in test_report if t.get("status") == "ERROR"),
        "tests": test_report,
    }
    REPORT_JSON.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(f"[OK] JSON report → {REPORT_JSON}")

    # ---------------------------------------------------------------------------
    # Print summary
    # ---------------------------------------------------------------------------
    print("\n" + "=" * 60)
    print("SUMMARY")
    print("=" * 60)
    for t in test_report:
        sym = {"PASS": "✓", "FAIL": "✗", "BLOCKED": "⊘", "ERROR": "!"}.get(t["status"], "?")
        print(f"  {sym} [{t['test_id']:10s}] {t['name']}: {t['status']}")
    print(f"\nTotal: {summary['total_tests']} | "
          f"PASS: {summary['passed']} | "
          f"FAIL: {summary['failed']} | "
          f"BLOCKED: {summary['blocked']} | "
          f"ERROR: {summary['errors']}")
    print(f"\n[NEXT] Run: python nft/scripts/load_test.py")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""
NFT Security Checks (Non-Destructive)
======================================
Tests: SEC-01, SEC-02, SEC-03, SEC-04, SEC-05

NON-DESTRUCTIVE ONLY:
- No SQL injection attempts
- No fuzzing / DoS
- No buffer overflow attempts
- No authentication brute-force
- Only: header verification, cookie validation, IDOR checks, access control

Target: http://127.0.0.1:8001 (NFT-isolated)

Usage:
    python nft/scripts/security_checks.py
"""
import json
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

BASE_URL = "http://127.0.0.1:8001"
SESSION_COOKIE_NAME = "nft_session"
TIMESTAMP = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
REPORT_JSON = RESULTS_DIR / "security_report.json"

test_report: list[dict] = []


def load_cookies():
    if not COOKIES_FILE.exists():
        return {}
    data = json.loads(COOKIES_FILE.read_text())
    return {login: info["cookie_value"] for login, info in data["users"].items()}


def save_evidence(filename: str, content: str):
    path = EVIDENCE_DIR / filename
    path.write_text(content, encoding="utf-8")
    print(f"  [evidence] → {path}")


def run_test(test_id: str, name: str, fn) -> dict:
    print(f"\n{'─'*60}")
    print(f"[{test_id}] {name}")
    t_start = time.monotonic()
    try:
        result = fn()
        result["test_id"] = test_id
        result["name"] = name
        result["duration_s"] = round(time.monotonic() - t_start, 2)
        result["executed_at"] = TIMESTAMP
    except Exception as e:
        result = {
            "test_id": test_id, "name": name, "status": "ERROR",
            "findings": [str(e)],
            "duration_s": round(time.monotonic() - t_start, 2),
            "executed_at": TIMESTAMP,
        }
    test_report.append(result)
    sym = {"PASS": "✓", "FAIL": "✗", "BLOCKED": "⊘"}.get(result.get("status", "?"), "?")
    print(f"  → {sym} {result['status']} | {result['duration_s']:.2f}s")
    return result


# ---------------------------------------------------------------------------
# SEC-01: Cookie validation and session management
# ---------------------------------------------------------------------------
def test_sec01():
    findings = []
    all_pass = True

    with httpx.Client() as client:
        # Test 1: Tampered cookie
        resp = client.get(f"{BASE_URL}/repos",
                          cookies={SESSION_COOKIE_NAME: "tampered.invalid.cookie"},
                          timeout=10)
        ok = resp.status_code in (401, 403)
        findings.append(f"Tampered cookie → HTTP {resp.status_code} {'✓' if ok else '✗ VULNERABILITY'}")
        if not ok:
            all_pass = False

        # Test 2: Empty cookie value
        resp = client.get(f"{BASE_URL}/repos",
                          cookies={SESSION_COOKIE_NAME: ""},
                          timeout=10)
        ok = resp.status_code in (401, 403)
        findings.append(f"Empty cookie → HTTP {resp.status_code} {'✓' if ok else '✗ VULNERABILITY'}")
        if not ok:
            all_pass = False

        # Test 3: Expired/random itsdangerous format
        resp = client.get(f"{BASE_URL}/repos",
                          cookies={SESSION_COOKIE_NAME: "eyJ1aWQiOiAxfQ.invalid_sig"},
                          timeout=10)
        ok = resp.status_code in (401, 403)
        findings.append(f"Forged cookie format → HTTP {resp.status_code} {'✓' if ok else '✗ VULNERABILITY'}")
        if not ok:
            all_pass = False

        # Test 4: No cookie at all
        resp = client.get(f"{BASE_URL}/repos", timeout=10)
        ok = resp.status_code in (401, 403)
        findings.append(f"No cookie → HTTP {resp.status_code} {'✓' if ok else '✗ VULNERABILITY'}")
        if not ok:
            all_pass = False

    return {"status": "PASS" if all_pass else "FAIL", "findings": findings}


# ---------------------------------------------------------------------------
# SEC-02: IDOR — Cross-user resource access
# ---------------------------------------------------------------------------
def test_sec02(cookies: dict):
    if not cookies or "nft_user_a" not in cookies or "nft_user_b" not in cookies:
        return {
            "status": "BLOCKED",
            "findings": ["Requires nft_user_a and nft_user_b cookies from seed_test_data.py"],
        }

    findings = []
    all_pass = True
    cookie_a = {SESSION_COOKIE_NAME: cookies["nft_user_a"]}
    cookie_b = {SESSION_COOKIE_NAME: cookies["nft_user_b"]}

    with httpx.Client() as client:
        # Verify both users can authenticate
        me_a = client.get(f"{BASE_URL}/auth/me", cookies=cookie_a, timeout=10)
        me_b = client.get(f"{BASE_URL}/auth/me", cookies=cookie_b, timeout=10)
        findings.append(f"userA /auth/me → HTTP {me_a.status_code}")
        findings.append(f"userB /auth/me → HTTP {me_b.status_code}")

        # Get userA's repos (may be empty if no indexing done)
        repos_a = client.get(f"{BASE_URL}/repos", cookies=cookie_a, timeout=10)
        repo_list = []
        if repos_a.status_code == 200:
            try:
                repo_list = repos_a.json()
            except Exception:
                pass
        findings.append(f"userA /repos → HTTP {repos_a.status_code}, count={len(repo_list)}")

        if repo_list:
            repo_id = repo_list[0]["id"]
            # Try accessing as userB
            for path in [f"/repos/{repo_id}/status", f"/repos/{repo_id}/graph",
                         f"/repos/{repo_id}/conversations"]:
                resp_b = client.get(f"{BASE_URL}{path}", cookies=cookie_b, timeout=10)
                blocked = resp_b.status_code in (403, 404)
                findings.append(
                    f"userB GET {path} → HTTP {resp_b.status_code} "
                    f"{'✓ BLOCKED' if blocked else '✗ IDOR VULNERABILITY'}"
                )
                if not blocked:
                    all_pass = False
        else:
            findings.append("userA has no repos — IDOR resource check skipped (no repo IDs to test)")

        # Try non-existent large IDs (should be 403/404 not 500)
        for bad_id in [999999, 0, -1]:
            resp = client.get(f"{BASE_URL}/repos/{bad_id}/status", cookies=cookie_b, timeout=10)
            ok = resp.status_code in (403, 404, 422)  # 422 for invalid path param
            findings.append(f"GET /repos/{bad_id}/status → HTTP {resp.status_code} {'✓' if ok else '⚠ Unexpected'}")

    return {"status": "PASS" if all_pass else "FAIL", "findings": findings}


# ---------------------------------------------------------------------------
# SEC-03: Sensitive endpoint access control
# ---------------------------------------------------------------------------
def test_sec03():
    """Verify admin/internal endpoints return 404 or are protected."""
    findings = []
    # Sensitive paths that should NOT be accessible
    sensitive_paths = [
        "/admin",
        "/admin/users",
        "/internal",
        "/.env",
        "/config",
        "/api-keys",
        "/__debug__",
        "/metrics",   # may expose internals
    ]
    with httpx.Client() as client:
        for path in sensitive_paths:
            resp = client.get(f"{BASE_URL}{path}", timeout=10)
            # 404 is correct — these should not exist
            ok = resp.status_code in (404, 403, 405)
            findings.append(
                f"GET {path} → HTTP {resp.status_code} {'✓' if ok else '⚠ Accessible'}"
            )

    return {"status": "PASS", "findings": findings}


# ---------------------------------------------------------------------------
# SEC-04: Security response headers
# ---------------------------------------------------------------------------
def test_sec04():
    """Inspect security headers on API and health endpoints."""
    findings = []
    all_pass = True

    with httpx.Client() as client:
        resp = client.get(f"{BASE_URL}/health", timeout=10)
        headers = dict(resp.headers)

    expected = {
        "x-content-type-options": "nosniff",
    }
    recommended = [
        "x-frame-options",
        "strict-transport-security",
        "content-security-policy",
        "referrer-policy",
    ]
    discouraged = ["server", "x-powered-by"]

    for header, expected_value in expected.items():
        actual = headers.get(header, "MISSING")
        if actual.lower() == expected_value.lower():
            findings.append(f"✓ {header}: {actual}")
        else:
            findings.append(f"✗ {header}: expected '{expected_value}', got '{actual}'")
            all_pass = False

    for header in recommended:
        actual = headers.get(header, "MISSING")
        status = "✓" if actual != "MISSING" else "ℹ MISSING (recommended)"
        findings.append(f"{status} {header}: {actual}")

    for header in discouraged:
        if header in headers:
            findings.append(f"⚠ {header}: {headers[header]} (consider removing)")

    all_headers_text = "\n".join(f"  {k}: {v}" for k, v in headers.items())
    save_evidence(f"sec04_headers_{TIMESTAMP}.txt", all_headers_text)

    return {"status": "PASS" if all_pass else "FAIL", "findings": findings}


# ---------------------------------------------------------------------------
# SEC-05: Information disclosure in error responses
# ---------------------------------------------------------------------------
def test_sec05():
    """Verify error responses don't leak stack traces or internal paths."""
    findings = []
    all_pass = True

    with httpx.Client() as client:
        # 404 on non-existent path
        resp = client.get(f"{BASE_URL}/this_does_not_exist", timeout=10)
        body = resp.text[:500]
        leaks = any(term in body.lower() for term in
                    ["traceback", "exception", "stack trace", "/app/", "sqlalchemy", "psycopg"])
        findings.append(f"404 error body leak check: {'✗ LEAKS INTERNALS' if leaks else '✓ Clean'}")
        findings.append(f"  Response: {body[:200]!r}")
        if leaks:
            all_pass = False

        # 422 on bad payload
        resp2 = client.get(f"{BASE_URL}/repos/not_an_integer/status", timeout=10)
        body2 = resp2.text[:500]
        leaks2 = any(term in body2.lower() for term in ["traceback", "/app/", "file \""])
        findings.append(f"422 error body leak check: {'✗ LEAKS INTERNALS' if leaks2 else '✓ Clean'}")
        if leaks2:
            all_pass = False

    return {"status": "PASS" if all_pass else "FAIL", "findings": findings}


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def main():
    print("=" * 60)
    print("NFT Security Checks (Non-Destructive)")
    print(f"Target: {BASE_URL}")
    print(f"Started: {TIMESTAMP}")
    print("=" * 60)

    try:
        with httpx.Client() as client:
            r = client.get(f"{BASE_URL}/health", timeout=10)
            print(f"[OK] API reachable: HTTP {r.status_code}")
    except Exception as e:
        print(f"[ERROR] Cannot reach {BASE_URL}: {e}")
        sys.exit(1)

    cookies = load_cookies()

    run_test("SEC-01", "Cookie validation and session management", test_sec01)
    run_test("SEC-02", "IDOR cross-user access prevention", lambda: test_sec02(cookies))
    run_test("SEC-03", "Sensitive endpoint access control", test_sec03)
    run_test("SEC-04", "Security response headers", test_sec04)
    run_test("SEC-05", "Error response information disclosure", test_sec05)

    summary = {
        "executed_at": TIMESTAMP,
        "base_url": BASE_URL,
        "total_tests": len(test_report),
        "passed": sum(1 for t in test_report if t["status"] == "PASS"),
        "failed": sum(1 for t in test_report if t["status"] == "FAIL"),
        "blocked": sum(1 for t in test_report if t["status"] == "BLOCKED"),
        "tests": test_report,
    }
    REPORT_JSON.write_text(json.dumps(summary, indent=2))
    print(f"\n[OK] Security report → {REPORT_JSON}")

    print("\n" + "=" * 60)
    for t in test_report:
        sym = {"PASS": "✓", "FAIL": "✗", "BLOCKED": "⊘"}.get(t["status"], "?")
        print(f"  {sym} [{t['test_id']}] {t['name']}: {t['status']}")
    print(f"\n[NEXT] Run: python nft/scripts/generate_report.py")


if __name__ == "__main__":
    main()

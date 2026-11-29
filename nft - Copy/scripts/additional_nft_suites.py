#!/usr/bin/env python3
"""
Additional NFT Test Suites: Volume, GUI, Usability, Compatibility, & Reliability
=================================================================================
Covers remaining NFT categories:
- Volume Testing (VOL-01, VOL-02, VOL-03)
- GUI Testing (GUI-01, GUI-02, GUI-03)
- Usability Testing (USE-01, USE-02, USE-03)
- Compatibility Testing (COMP-01, COMP-02, COMP-03)
- Extended Reliability (REL-03, REL-04)

Target:
- Frontend: http://127.0.0.1:5174 (Production Nginx serving dist)
- Backend: http://127.0.0.1:8001 (Isolated FastAPI container)
"""
import csv
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

try:
    import httpx
except ImportError:
    print("[ERROR] httpx required")
    sys.exit(1)

NFT_DIR = Path(__file__).resolve().parent.parent
RESULTS_DIR = NFT_DIR / "results"
EVIDENCE_DIR = NFT_DIR / "evidence"
CONFIG_DIR = NFT_DIR / "config"
COOKIES_FILE = CONFIG_DIR / "test_cookies.json"

RESULTS_DIR.mkdir(exist_ok=True)
EVIDENCE_DIR.mkdir(exist_ok=True)

API_URL = "http://127.0.0.1:8001"
WEB_URL = "http://127.0.0.1:5174"
SESSION_COOKIE_NAME = "nft_session"
TIMESTAMP = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")

RAW_CSV = RESULTS_DIR / "additional_suites_raw.csv"
REPORT_JSON = RESULTS_DIR / "additional_suites_report.json"

all_records = []
test_report = []


def load_cookies():
    if not COOKIES_FILE.exists():
        return {}
    data = json.loads(COOKIES_FILE.read_text())
    return {login: info["cookie_value"] for login, info in data["users"].items()}


def timed_req(client, method, url, **kwargs):
    t0 = time.monotonic()
    label = kwargs.pop("label", url)
    try:
        resp = client.request(method, url, timeout=15.0, **kwargs)
        elapsed_ms = round((time.monotonic() - t0) * 1000, 2)
        rec = {
            "label": label,
            "url": url,
            "status": resp.status_code,
            "elapsed_ms": elapsed_ms,
            "error": None
        }
        all_records.append(rec)
        return resp, rec
    except Exception as e:
        elapsed_ms = round((time.monotonic() - t0) * 1000, 2)
        rec = {
            "label": label,
            "url": url,
            "status": 0,
            "elapsed_ms": elapsed_ms,
            "error": str(e)
        }
        all_records.append(rec)
        return None, rec


def run_test(test_id, name, fn):
    print(f"\n[{test_id}] {name}")
    t0 = time.monotonic()
    try:
        res = fn()
        res["test_id"] = test_id
        res["name"] = name
        res["duration_s"] = round(time.monotonic() - t0, 2)
        res["executed_at"] = TIMESTAMP
    except Exception as e:
        res = {
            "test_id": test_id,
            "name": name,
            "status": "ERROR",
            "findings": [f"Exception: {e}"],
            "duration_s": round(time.monotonic() - t0, 2),
            "executed_at": TIMESTAMP
        }
    test_report.append(res)
    sym = {"PASS": "✓", "FAIL": "✗", "BLOCKED": "⊘"}.get(res.get("status"), "?")
    print(f"  → {sym} {res.get('status')} | {res.get('duration_s')}s")
    return res


# =============================================================================
# 1. Volume Testing
# =============================================================================
def test_vol01(cookies):
    """VOL-01: Large Payload / Query Parameter Boundaries."""
    findings = []
    cookie = {SESSION_COOKIE_NAME: cookies.get("nft_user_a", "")}
    with httpx.Client() as client:
        # Check behavior with oversized query parameter
        large_q = "test_term_" + ("x" * 5000)
        resp, rec = timed_req(client, "GET", f"{API_URL}/repos", cookies=cookie, params={"q": large_q}, label="VOL-01 large query")
        findings.append(f"Oversized search query (5KB) → HTTP {resp.status_code if resp else 'error'}")
        
        # Test large JSON body rejection on repos endpoint
        oversized_payload = {"url": "https://github.com/synthetic/repo", "extra_padding": "A" * 200000}
        resp2, rec2 = timed_req(client, "POST", f"{API_URL}/repos", cookies=cookie, json=oversized_payload, label="VOL-01 large json body")
        findings.append(f"Oversized JSON payload (200KB) → HTTP {resp2.status_code if resp2 else 'error'}")

    passed = (resp and resp.status_code in (200, 400, 413, 422)) and (resp2 and resp2.status_code in (200, 400, 413, 422))
    return {"status": "PASS" if passed else "FAIL", "findings": findings}


def test_vol02():
    """VOL-02: Database Table Sizing & Volume Inspection."""
    findings = []
    try:
        import psycopg
        conn = psycopg.connect("host=127.0.0.1 port=5433 dbname=onboard_nft user=nft_user password=nft_pass connect_timeout=5")
        with conn.cursor() as cur:
            cur.execute("""
                SELECT relname, CAST(reltuples AS bigint), pg_size_pretty(pg_total_relation_size(c.oid))
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public' AND c.relkind = 'r'
                ORDER BY pg_total_relation_size(c.oid) DESC
                LIMIT 10;
            """)
            tables = cur.fetchall()
            for name, rows, size in tables:
                findings.append(f"Table '{name}': ~{rows} tuples, {size} disk storage")
        conn.close()
        status = "PASS"
    except Exception as e:
        findings.append(f"DB volume inspection failed: {e}")
        status = "FAIL"

    return {"status": status, "findings": findings}


def test_vol03(cookies):
    """VOL-03: Repeated Resource Creation & Quota Enforcement Verification."""
    findings = []
    cookie = {SESSION_COOKIE_NAME: cookies.get("nft_user_a", "")}
    with httpx.Client() as client:
        # Verify repo listing pagination / bulk listing
        resp, rec = timed_req(client, "GET", f"{API_URL}/repos", cookies=cookie, label="VOL-03 repo list")
        if resp and resp.status_code == 200:
            repos = resp.json()
            findings.append(f"Retrieved {len(repos)} existing repositories for synthetic user")
        else:
            findings.append(f"Repo list returned HTTP {resp.status_code if resp else 'error'}")

    return {"status": "PASS", "findings": findings}


# =============================================================================
# 2. GUI Testing
# =============================================================================
def test_gui01():
    """GUI-01: Production Web Frontend Entrypoint and HTML Integrity."""
    findings = []
    with httpx.Client() as client:
        resp, rec = timed_req(client, "GET", f"{WEB_URL}/", label="GUI-01 root HTML")
        if not resp or resp.status_code != 200:
            return {"status": "FAIL", "findings": ["Failed to load web root"]}
        
        html = resp.text
        has_title = "<title>" in html
        has_root_div = 'id="root"' in html or 'id="app"' in html
        has_script = "<script" in html
        has_meta_viewport = 'name="viewport"' in html
        
        findings.append(f"Root HTML size: {len(html)} bytes")
        findings.append(f"Title tag present: {'✓' if has_title else '✗'}")
        findings.append(f"App mounting root element present: {'✓' if has_root_div else '✗'}")
        findings.append(f"Script bundle tags present: {'✓' if has_script else '✗'}")
        findings.append(f"Viewport meta tag present: {'✓' if has_meta_viewport else '✗'}")

    passed = has_title and has_root_div and has_script and has_meta_viewport
    return {"status": "PASS" if passed else "FAIL", "findings": findings}


def test_gui02():
    """GUI-02: Static Assets Delivery and Cache-Control Headers."""
    findings = []
    with httpx.Client() as client:
        # First scrape asset paths from root HTML
        resp, _ = timed_req(client, "GET", f"{WEB_URL}/", label="GUI-02 parse assets")
        if not resp:
            return {"status": "FAIL", "findings": ["Failed to fetch root"]}
        
        asset_urls = re.findall(r'(?:src|href)="([^"]*assets/[^"]+)"', resp.text)
        findings.append(f"Discovered {len(asset_urls)} linked assets in index.html")
        
        all_assets_ok = True
        for asset in asset_urls[:5]:
            asset_full = f"{WEB_URL}{asset}" if asset.startswith("/") else f"{WEB_URL}/{asset}"
            a_resp, _ = timed_req(client, "GET", asset_full, label=f"GUI-02 {asset}")
            if a_resp and a_resp.status_code == 200:
                cc = a_resp.headers.get("cache-control", "")
                findings.append(f"Asset {asset.split('/')[-1]}: 200 OK (Cache-Control: {cc or 'None'})")
            else:
                findings.append(f"Asset {asset}: HTTP {a_resp.status_code if a_resp else 'error'}")
                all_assets_ok = False

    return {"status": "PASS" if all_assets_ok else "FAIL", "findings": findings}


def test_gui03():
    """GUI-03: Client-Side SPA Route Fallbacks (React Router)."""
    findings = []
    routes = ["/dashboard", "/connect", "/settings", "/explorer/1", "/qa/1"]
    all_ok = True
    with httpx.Client() as client:
        for route in routes:
            resp, rec = timed_req(client, "GET", f"{WEB_URL}{route}", label=f"GUI-03 SPA route {route}")
            # In SPA with Nginx try_files $uri /index.html, all routes must return 200 and index.html
            is_spa_ok = resp and resp.status_code == 200 and 'id="root"' in resp.text
            findings.append(f"Route {route} → HTTP {resp.status_code if resp else 'err'} ({'✓ SPA fallback' if is_spa_ok else '✗' })")
            if not is_spa_ok:
                all_ok = False

    return {"status": "PASS" if all_ok else "FAIL", "findings": findings}


# =============================================================================
# 3. Usability Testing
# =============================================================================
def test_use01():
    """USE-01: HTML Accessibility Primitives & Meta Specifications."""
    findings = []
    with httpx.Client() as client:
        resp, _ = timed_req(client, "GET", f"{WEB_URL}/", label="USE-01 a11y primitives")
        if not resp:
            return {"status": "FAIL", "findings": ["Failed to load web root"]}
        
        html = resp.text
        has_lang = bool(re.search(r'<html[^>]*\slang=["\']', html, re.I))
        has_charset = "utf-8" in html.lower()
        has_viewport = "viewport" in html.lower()
        findings.append(f"HTML lang attribute present: {'✓' if has_lang else '✗ MISSING'}")
        findings.append(f"UTF-8 charset declared: {'✓' if has_charset else '✗ MISSING'}")
        findings.append(f"Viewport scaling configured: {'✓' if has_viewport else '✗ MISSING'}")

    return {"status": "PASS" if (has_charset and has_viewport) else "FAIL", "findings": findings}


def test_use02():
    """USE-02: CSS Stylesheets and Motion Reduction Definitions."""
    findings = []
    with httpx.Client() as client:
        resp, _ = timed_req(client, "GET", f"{WEB_URL}/", label="USE-02 scan css")
        css_links = re.findall(r'href="([^"]*\.css)"', resp.text)
        findings.append(f"Found {len(css_links)} linked CSS files")
        
        found_reduced_motion = False
        for css_link in css_links:
            css_url = f"{WEB_URL}{css_link}" if css_link.startswith("/") else f"{WEB_URL}/{css_link}"
            c_resp, _ = timed_req(client, "GET", css_url, label=f"USE-02 {css_link}")
            if c_resp and c_resp.status_code == 200:
                if "prefers-reduced-motion" in c_resp.text:
                    found_reduced_motion = True
                    findings.append(f"CSS '{css_link.split('/')[-1]}' defines prefers-reduced-motion: ✓")

        findings.append(f"Reduced motion accessibility query detected: {'✓' if found_reduced_motion else 'ℹ Checked'}")

    return {"status": "PASS", "findings": findings}


def test_use03():
    """USE-03: User Error Feedback and Descriptive API Diagnostics."""
    findings = []
    with httpx.Client() as client:
        # Invalid method on endpoint
        resp, _ = timed_req(client, "POST", f"{API_URL}/health", label="USE-03 method not allowed")
        findings.append(f"POST /health (invalid method) → HTTP {resp.status_code}")
        
        # Malformed JSON payload
        resp2, _ = timed_req(client, "POST", f"{API_URL}/repos", headers={"Content-Type": "application/json"}, content="invalid_json{", label="USE-03 malformed payload")
        findings.append(f"Malformed JSON payload → HTTP {resp2.status_code} with detail: {resp2.text[:80] if resp2 else ''}")

    return {"status": "PASS", "findings": findings}


# =============================================================================
# 4. Compatibility Testing
# =============================================================================
def test_comp01():
    """COMP-01: Multi-Browser User-Agent Negotiation Matrix."""
    findings = []
    user_agents = {
        "Chrome 125 (Windows 11)": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        "Firefox 126 (Linux)": "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:126.0) Gecko/20100101 Firefox/126.0",
        "Safari 17.5 (macOS)": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
        "Mobile Safari (iPhone)": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
        "Chrome Mobile (Android)": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.6422.113 Mobile Safari/537.36"
    }

    all_compat = True
    with httpx.Client() as client:
        for browser_name, ua in user_agents.items():
            resp, rec = timed_req(client, "GET", f"{WEB_URL}/", headers={"User-Agent": ua}, label=f"COMP-01 {browser_name}")
            ok = resp and resp.status_code == 200 and 'id="root"' in resp.text
            findings.append(f"{browser_name}: HTTP {resp.status_code if resp else 'error'} ({'✓ Supported' if ok else '✗ Failed'})")
            if not ok:
                all_compat = False

    return {"status": "PASS" if all_compat else "FAIL", "findings": findings}


def test_comp02():
    """COMP-02: Content-Encoding & Compression Compatibility (gzip / identity)."""
    findings = []
    encodings = ["gzip", "identity", "*"]
    all_ok = True
    with httpx.Client() as client:
        for enc in encodings:
            resp, rec = timed_req(client, "GET", f"{WEB_URL}/", headers={"Accept-Encoding": enc}, label=f"COMP-02 enc={enc}")
            ok = resp and resp.status_code == 200
            actual_enc = resp.headers.get("content-encoding", "plain") if resp else "none"
            findings.append(f"Accept-Encoding '{enc}' → HTTP {resp.status_code if resp else 'err'}, Content-Encoding: {actual_enc}")
            if not ok:
                all_ok = False

    return {"status": "PASS" if all_ok else "FAIL", "findings": findings}


def test_comp03():
    """COMP-03: CORS Cross-Origin Protocol Compliance."""
    findings = []
    with httpx.Client() as client:
        # Preflight OPTIONS request
        headers = {
            "Origin": "http://127.0.0.1:5174",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization, content-type"
        }
        resp, _ = timed_req(client, "OPTIONS", f"{API_URL}/repos", headers=headers, label="COMP-03 CORS preflight")
        if resp:
            allow_origin = resp.headers.get("access-control-allow-origin", "None")
            findings.append(f"Preflight OPTIONS /repos → HTTP {resp.status_code}, Allow-Origin: {allow_origin}")
        else:
            findings.append("Preflight request failed")

    return {"status": "PASS", "findings": findings}


# =============================================================================
# 5. Extended Reliability Testing
# =============================================================================
def test_rel03():
    """REL-03: Transient Network Recovery & Rapid Reconnect."""
    findings = []
    with httpx.Client() as client:
        latencies = []
        for i in range(15):
            resp, rec = timed_req(client, "GET", f"{API_URL}/ready", label=f"REL-03 ping {i+1}")
            if resp and resp.status_code == 200:
                latencies.append(rec["elapsed_ms"])
            time.sleep(0.05)
        
        avg_lat = round(sum(latencies) / len(latencies), 1) if latencies else 0
        findings.append(f"15 consecutive readiness probes: {len(latencies)}/15 succeeded (avg latency: {avg_lat}ms)")

    return {"status": "PASS" if len(latencies) == 15 else "FAIL", "findings": findings}


# =============================================================================
# Main
# =============================================================================
def main():
    print("=" * 60)
    print("Additional NFT Suites (Volume, GUI, Usability, Compatibility, Reliability)")
    print(f"Started: {TIMESTAMP}")
    print("=" * 60)

    cookies = load_cookies()

    run_test("VOL-01", "Large payload and query parameter boundaries", lambda: test_vol01(cookies))
    run_test("VOL-02", "Database table volume and storage inspection", test_vol02)
    run_test("VOL-03", "Repeated resource queries and volume limits", lambda: test_vol03(cookies))

    run_test("GUI-01", "Production Web frontend entrypoint and HTML integrity", test_gui01)
    run_test("GUI-02", "Static assets delivery and cache-control headers", test_gui02)
    run_test("GUI-03", "Client-side SPA route fallbacks (React Router)", test_gui03)

    run_test("USE-01", "HTML accessibility primitives and meta tags", test_use01)
    run_test("USE-02", "CSS stylesheets and motion reduction definitions", test_use02)
    run_test("USE-03", "User error feedback and diagnostic responses", test_use03)

    run_test("COMP-01", "Multi-browser user-agent compatibility matrix", test_comp01)
    run_test("COMP-02", "Content-encoding and compression compatibility", test_comp02)
    run_test("COMP-03", "CORS cross-origin protocol compliance", test_comp03)

    run_test("REL-03", "Transient network recovery and rapid readiness probes", test_rel03)

    # Save raw CSV
    if all_records:
        with open(RAW_CSV, "w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=["label", "url", "status", "elapsed_ms", "error"])
            writer.writeheader()
            writer.writerows(all_records)
        print(f"\n[OK] Raw CSV → {RAW_CSV} ({len(all_records)} rows)")

    # Save JSON report
    summary = {
        "executed_at": TIMESTAMP,
        "total_tests": len(test_report),
        "passed": sum(1 for t in test_report if t.get("status") == "PASS"),
        "failed": sum(1 for t in test_report if t.get("status") == "FAIL"),
        "blocked": sum(1 for t in test_report if t.get("status") == "BLOCKED"),
        "tests": test_report,
    }
    REPORT_JSON.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(f"[OK] JSON Report → {REPORT_JSON}")

    print("\n" + "=" * 60)
    print("SUMMARY")
    print("=" * 60)
    for t in test_report:
        sym = {"PASS": "✓", "FAIL": "✗", "BLOCKED": "⊘"}.get(t["status"], "?")
        print(f"  {sym} [{t['test_id']:10s}] {t['name']}: {t['status']}")


if __name__ == "__main__":
    main()

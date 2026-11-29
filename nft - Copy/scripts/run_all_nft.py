#!/usr/bin/env python3
"""
NFT Master Runner
=================
Runs all NFT test scripts in sequence and generates the final report.

Usage:
    python nft/scripts/run_all_nft.py [--skip-stack] [--skip-seed]

Options:
    --skip-stack   Skip starting/stopping the Docker NFT stack
    --skip-seed    Skip the data seeding step

Sequence:
    1. Start NFT Docker stack (codeverse-nft)
    2. Wait for API health check
    3. Seed synthetic test data
    4. Run server_baseline.py
    5. Run load_test.py
    6. Run security_checks.py
    7. Generate final reports

SAFETY:
- All targets are 127.0.0.1:8001 (NFT-isolated loopback only)
- Never touches production services
"""
import subprocess
import sys
import time
from pathlib import Path

NFT_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = NFT_DIR / "scripts"
CONFIG_DIR = NFT_DIR / "config"
COMPOSE_FILE = CONFIG_DIR / "docker-compose.nft.yml"
PROJECT_NAME = "codeverse-nft"

try:
    import httpx
except ImportError:
    print("[ERROR] httpx required. Run: pip install httpx")
    sys.exit(1)

skip_stack = "--skip-stack" in sys.argv
skip_seed = "--skip-seed" in sys.argv


def run_script(name: str, script: Path) -> bool:
    print(f"\n{'='*60}")
    print(f"[RUNNING] {name}")
    print(f"{'='*60}")
    result = subprocess.run([sys.executable, str(script)], capture_output=False)
    if result.returncode != 0:
        print(f"[WARN] {name} exited with code {result.returncode}")
        return False
    return True


def wait_for_health(url: str, retries: int = 30, delay: float = 5.0) -> bool:
    print(f"[WAIT] Polling {url} for health...")
    for i in range(retries):
        try:
            resp = httpx.get(url, timeout=5)
            if resp.status_code == 200:
                print(f"[OK] API healthy after {(i+1)*delay:.0f}s")
                return True
        except Exception:
            pass
        print(f"  Attempt {i+1}/{retries}...")
        time.sleep(delay)
    print("[ERROR] API did not become healthy in time")
    return False


# ---------------------------------------------------------------------------
# Step 1: Start NFT stack
# ---------------------------------------------------------------------------
if not skip_stack:
    print(f"\n[STEP 1] Starting NFT Docker stack ({PROJECT_NAME})")
    result = subprocess.run([
        "docker", "compose", "-p", PROJECT_NAME,
        "-f", str(COMPOSE_FILE), "up", "-d"
    ], capture_output=False)
    if result.returncode != 0:
        print("[ERROR] Failed to start NFT stack")
        sys.exit(1)

    # Wait for API
    if not wait_for_health("http://127.0.0.1:8001/health", retries=30, delay=5.0):
        print("[ERROR] Aborting — API not reachable")
        sys.exit(1)
else:
    print("[SKIP] Docker stack startup skipped")

# ---------------------------------------------------------------------------
# Step 2: Seed test data
# ---------------------------------------------------------------------------
if not skip_seed:
    print(f"\n[STEP 2] Seeding synthetic test data")
    run_script("seed_test_data", SCRIPTS_DIR / "seed_test_data.py")
else:
    print("[SKIP] Seed step skipped")

# ---------------------------------------------------------------------------
# Step 3-5: Run test suites
# ---------------------------------------------------------------------------
results = []
results.append(("Server Baseline", run_script("server_baseline", SCRIPTS_DIR / "server_baseline.py")))
results.append(("Load & Stress Tests", run_script("load_test", SCRIPTS_DIR / "load_test.py")))
results.append(("Security Checks", run_script("security_checks", SCRIPTS_DIR / "security_checks.py")))
results.append(("Additional Suites (Vol, GUI, Use, Comp, Rel)", run_script("additional_suites", SCRIPTS_DIR / "additional_nft_suites.py")))

# ---------------------------------------------------------------------------
# Step 6: Generate reports
# ---------------------------------------------------------------------------
print(f"\n[STEP 6] Generating final reports")
run_script("generate_report", SCRIPTS_DIR / "generate_report.py")

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
print(f"\n{'='*60}")
print("NFT RUN COMPLETE")
print(f"{'='*60}")
for name, ok in results:
    sym = "✓" if ok else "⚠"
    print(f"  {sym} {name}")

print(f"\nResults: {NFT_DIR / 'results'}")
print(f"Reports: {NFT_DIR / 'reports'}")
print(f"\nOpen the HTML dashboard: nft/reports/nft_dashboard.html")

"""Run revision-labelled non-functional checks on a disposable local stack."""

import argparse
import json
import os
import platform
import secrets
import shutil
import subprocess
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

import httpx

NFT = Path(__file__).resolve().parents[1]
ROOT = NFT.parent
API = "http://127.0.0.1:8001"
WEB = "http://127.0.0.1:5174"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def headers(session):
    return {"Cookie": f"session={session}"}


def poll(probe, timeout):
    started = time.monotonic()
    deadline = started + timeout
    while time.monotonic() < deadline:
        try:
            if probe():
                return round(time.monotonic() - started, 2)
        except httpx.TransportError:
            pass
        time.sleep(0.25)
    raise RuntimeError(f"Condition did not become true within {timeout}s")


class Run:
    def __init__(self, profile, revision, dirty):
        self.profile = profile
        self.revision = revision
        self.started_at = datetime.now(UTC)
        self.artifacts = NFT / "artifacts" / f"{self.started_at:%Y%m%dT%H%M%S%fZ}"
        self.artifacts.mkdir(parents=True)
        self.env = dict(
            os.environ,
            NFT_REVISION=revision,
            NFT_SESSION_SECRET=secrets.token_urlsafe(48),
            NFT_RATE_LIMIT_ENABLED="true",
            NFT_ARTIFACTS=str(self.artifacts),
        )
        self.project = f"codeverse-nft-{self.started_at:%Y%m%d%H%M%S}-{os.getpid()}"
        self.compose_cmd = [
            "docker", "compose", "-p", self.project,
            "-f", str(NFT / "config" / "docker-compose.nft.yml"),
        ]
        self.client = httpx.Client(trust_env=False, timeout=8)
        self.results = []
        self.metadata = {
            "started_at": self.started_at.isoformat(),
            "revision": revision,
            "dirty_worktree": dirty,
            "host": platform.platform(),
            "logical_cpus": os.cpu_count(),
            "profile": profile,
            "fixture_source_files": {"small": 50, "large": 2100},
            "providers": "local Git fixtures and hash embeddings; no external AI",
        }

    def command(self, args, *, capture=False, timeout=180):
        result = subprocess.run(
            args, cwd=ROOT, env=self.env, check=True, text=True,
            stdout=subprocess.PIPE if capture else None, timeout=timeout,
        )
        return result.stdout if capture else None

    def compose(self, *args, **kwargs):
        return self.command([*self.compose_cmd, *args], **kwargs)

    def check(self, case, function):
        started = time.monotonic()
        try:
            evidence = function()
            status = "PASS"
        except (RuntimeError, httpx.HTTPError, subprocess.SubprocessError, OSError, ValueError) as exc:
            status = "FAIL"
            # Do not include command arguments, HTTP headers, or credentials in evidence.
            evidence = str(exc) if isinstance(exc, RuntimeError) else type(exc).__name__
        self.results.append({
            "id": case, "status": status,
            "duration_s": round(time.monotonic() - started, 2), "evidence": evidence,
        })
        print(f"{status} {case}: {evidence}", flush=True)
        return status == "PASS"

    def start(self):
        self.compose("up", "--build", "--wait", "--wait-timeout", "120", "web", timeout=900)
        self.metadata["compose_images"] = json.loads(self.compose("images", "--format", "json", capture=True))
        self.metadata["docker_host"] = json.loads(self.command([
            "docker", "info", "--format", '{"cpus":{{.NCPU}},"memory_bytes":{{.MemTotal}}}',
        ], capture=True))
        poll(lambda: self.client.get(f"{WEB}/api/ready").status_code == 200, timeout=25)
        seed = self.compose("exec", "-T", "api", "python", "/nft-seed.py", capture=True)
        self.fixtures = json.loads(seed)
        self.owner = headers(self.fixtures["owner"])
        self.other = headers(self.fixtures["other"])
        self.metadata["small_repo_id"] = self.small = self.register("small", self.owner)
        self.wait_for_index(self.small, self.owner)
        self.metadata["other_repo_id"] = self.other_repo = self.register("small", self.other)
        self.wait_for_index(self.other_repo, self.other)
        self.env.update(NFT_OWNER=self.fixtures["owner"], NFT_SMALL_REPO=str(self.small))
        return "Ready; two separately owned local repositories indexed through the API"

    def register(self, fixture, session):
        result = self.client.post(
            f"{API}/repos", headers=session, json={"url": self.fixtures[fixture], "branch": "main"},
        )
        require(result.status_code == 202, f"Registration returned HTTP {result.status_code}")
        return result.json()["id"]

    def repo(self, repo_id, session):
        return self.client.get(f"{API}/repos/{repo_id}", headers=session).raise_for_status().json()

    def wait_for_index(self, repo_id, session):
        def indexed():
            repo = self.repo(repo_id, session)
            require(repo["status"] != "failed", f"Fixture {repo_id} failed indexing: {repo['error']}")
            return repo["status"] == "ready" and bool(repo["commit_sha"])
        return poll(indexed, timeout=180)

    def server(self):
        ready = self.client.get(f"{API}/ready")
        require(ready.status_code == 200 and ready.json().get("revision") == self.revision,
                "Readiness did not report the checked-out revision")
        require(ready.headers.get("Cache-Control") == "no-store", "Readiness response is cacheable")
        require(self.compose("exec", "-T", "api", "id", "-u", capture=True).strip() != "0",
                "API runs as root")
        sample = self.compose("ps", "-q", "api", "db", "web", capture=True).split()
        return self.command(
            ["docker", "stats", "--no-stream", "--format", "{{json .}}", *sample], capture=True,
        ).splitlines()

    def ownership(self):
        for repo_id, owner, other in [(self.small, self.owner, self.other),
                                      (self.other_repo, self.other, self.owner)]:
            for method, suffix, body in [
                ("GET", "", None), ("GET", "/files", None), ("GET", "/map", None),
                ("GET", "/conversations", None), ("POST", "/search", {"query": "component"}),
            ]:
                url = f"{API}/repos/{repo_id}{suffix}"
                for session, expected in [({}, 401), (owner, 200), (other, 404)]:
                    response = self.client.request(method, url, headers=session, json=body)
                    require(response.status_code == expected,
                            f"{method} {suffix or 'repository'}: got {response.status_code}, expected {expected}")
        return "Both owners verified: anonymous 401, owner 200, other user 404"

    def protection(self):
        for url in (f"{API}/health", f"{WEB}/api/health", WEB):
            response = self.client.get(url)
            require(response.status_code == 200, f"{url} returned HTTP {response.status_code}")
            require(response.headers.get_list("X-Content-Type-Options") == ["nosniff"],
                    f"{url} must send one nosniff header")
            require(response.headers.get("X-Frame-Options") == "DENY", f"{url} missing DENY")
        require("Content-Security-Policy-Report-Only" in self.client.get(WEB).headers,
                "Browser page missing the currently configured report-only CSP")
        for path in ("/docs", "/openapi.json"):
            require(self.client.get(f"{API}{path}").status_code == 404, f"{path} is enabled")
        require(self.client.get(f"{API}/repos/{self.small}/source/.env", headers=self.owner).status_code == 403,
                "Indexed sensitive file was not denied")
        return "Direct API and proxy headers, disabled docs, and sensitive-file policy verified"

    def input_limits(self):
        url = f"{API}/repos/{self.small}/search"
        for size, expected in [(500, 200), (501, 422), (200_000, 413)]:
            response = self.client.post(url, headers=self.owner, json={"query": "x" * size})
            require(response.status_code == expected,
                    f"Search query of {size} bytes returned {response.status_code}, expected {expected}")
        return "Search schema and request-body limits verified at their boundaries"

    def rate_limit(self):
        session = headers(self.fixtures["guardrail"])
        repo_id = self.register("small", session)
        self.wait_for_index(repo_id, session)
        url = f"{API}/repos/{repo_id}/search"
        for request_number in range(1, 62):
            response = self.client.post(url, headers=session, json={"query": "component", "k": 1})
            expected = 200 if request_number <= 60 else 429
            require(response.status_code == expected,
                    f"Request {request_number}: got {response.status_code}, expected {expected}")
        retry_after = response.headers.get("Retry-After", "")
        require(retry_after.isdecimal() and 1 <= int(retry_after) <= 60, "Invalid Retry-After")
        return f"60 searches succeeded; request 61 returned 429, Retry-After={retry_after}s"

    def session_revocation(self):
        session = headers(self.fixtures["guardrail"])
        require(self.client.get(f"{API}/auth/me", headers=session).status_code == 200,
                "Synthetic session does not work before logout")
        require(self.client.post(f"{API}/auth/logout-all", headers=session).status_code == 200,
                "Logout-all did not succeed")
        require(self.client.get(f"{API}/auth/me", headers=session).status_code == 401,
                "The previous session still works after logout-all")
        return "Previously issued synthetic session was invalidated"

    def db_recovery(self):
        require(self.client.get(f"{API}/ready").status_code == 200, "Database was not initially ready")
        self.compose("stop", "-t", "5", "db")
        try:
            outage = poll(lambda: self.client.get(f"{API}/ready").status_code == 503, timeout=10)
            require(self.client.get(f"{API}/health").status_code == 200, "Liveness failed during outage")
        finally:
            self.compose("start", "db")
        recovery = poll(lambda: self.client.get(f"{API}/ready").status_code == 200, timeout=30)
        return {"readiness": [200, 503, 200], "outage_s": outage, "recovery_s": recovery}

    def volume(self):
        self.large = self.register("large", self.owner)
        elapsed = self.wait_for_index(self.large, self.owner)
        files = self.client.get(f"{API}/repos/{self.large}/files", headers=self.owner).raise_for_status().json()
        source_count = sum(row["path"].endswith(".py") for row in files)
        require(source_count == 2100, f"Only {source_count}/2100 source files found after indexing")
        self.env["NFT_LARGE_REPO"] = str(self.large)
        return {"repo_id": self.large, "source_files": source_count, "index_s": elapsed}

    def capacity_setup(self):
        # Recreate only the API container with the limiter off; keep the indexed database.
        self.env["NFT_RATE_LIMIT_ENABLED"] = "false"
        self.compose("up", "-d", "--wait", "--wait-timeout", "120", "web")
        self.compose("restart", "web")  # refresh the Nginx upstream after API recreation
        poll(lambda: self.client.get(f"{WEB}/api/ready").status_code == 200, timeout=30)
        return "Rate limiter disabled for capacity testing only"

    def load(self, script):
        report = self.artifacts / f"k6-{script}.json"
        with report.open("w", encoding="utf-8") as output:
            result = subprocess.run(
                [*self.compose_cmd, "run", "--rm", "-T", "-e", "NFT_OWNER", "-e", "NFT_SMALL_REPO",
                 "-e", "NFT_LARGE_REPO", "k6", "run", "--quiet", f"/scripts/{script}.js"],
                cwd=ROOT, env=self.env, stdout=output, timeout=240, check=False,
            )
        require(result.returncode == 0, f"k6 returned {result.returncode}; see {report.name}")
        return report.name

    def indexing_load(self):
        # Start the independent contention trial without any requests left over from capacity.
        self.compose("restart", "api")
        poll(lambda: self.client.get(f"{API}/ready").status_code == 200, timeout=45)
        return self.load("indexing")

    def frontend(self, script):
        npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
        require(npm, "Install Node.js and run npm ci in the NFT workspace")
        self.env["NFT_BROWSER_REPORT"] = script.replace("test:", "")
        self.command([npm, "--prefix", str(NFT), "run", script], timeout=480)
        return f"See {script} artifacts"

    def blocked(self, reason, *cases):
        for case in cases:
            self.results.append({"id": case, "status": "BLOCKED", "evidence": reason})

    def execute(self):
        smoke = [
            ("SRV-01", self.server),
            ("SEC-02", self.ownership),
            ("SEC-03/04", self.protection),
            ("VOL-02", self.input_limits),
            ("LOAD-03", self.rate_limit),
            ("SEC-01", self.session_revocation),
            ("REL-03", self.db_recovery),
            ("GUI-SMOKE", lambda: self.frontend("test:smoke")),
        ]
        full = ("VOL-01", "GUI/COMP/USE/REL", "CAPACITY-SETUP", "LOAD-01/02", "STRESS-01", "PERF-01")
        if not self.check("SETUP", self.start):
            self.blocked("Disposable stack or fixture setup failed", *(case for case, _ in smoke))
            if self.profile == "full":
                self.blocked("Disposable stack or fixture setup failed", *full)
            return
        for case, function in smoke:
            self.check(case, function)
        if self.profile == "smoke":
            return
        if self.check("VOL-01", self.volume):
            self.check("GUI/COMP/USE/REL", lambda: self.frontend("test:browser"))
            if self.check("CAPACITY-SETUP", self.capacity_setup):
                self.check("LOAD-01/02", lambda: self.load("capacity"))
                self.check("STRESS-01", self.indexing_load)
            else:
                self.blocked("Capacity setup failed", "LOAD-01/02", "STRESS-01")
        else:
            self.blocked("Large fixture did not index", "GUI/COMP/USE/REL", "CAPACITY-SETUP",
                         "LOAD-01/02", "STRESS-01")
        self.check("PERF-01", lambda: self.frontend("test:performance"))

    def finish(self):
        self.client.close()
        self.check("CLEANUP", lambda: self.compose("down", "-v", "--remove-orphans", "--rmi", "local", timeout=90))
        (self.artifacts / "summary.json").write_text(
            json.dumps({**self.metadata, "checks": self.results}, indent=2) + "\n", encoding="utf-8",
        )
        print(f"Evidence: {self.artifacts}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=("smoke", "full"), default="smoke")
    args = parser.parse_args()
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    dirty = bool(subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT, text=True))
    run = Run(args.profile, revision, dirty)
    try:
        run.execute()
    finally:
        run.finish()
    return int(any(result["status"] != "PASS" for result in run.results))


if __name__ == "__main__":
    sys.exit(main())

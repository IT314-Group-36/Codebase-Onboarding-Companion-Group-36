"""Tests added by the MuTAP-style mutation-testing round (see mutation_testing/REPORT.md).

Each group targets mutants that SURVIVED the original suite in phase 1 (surviving mutants = weaknesses of the
tests, exactly the signal MuTAP uses to augment its prompt). Pure logic only: no DB, network or LLM needed.
"""
import networkx as nx
import pytest

from ai_pipeline import stack_detector as sd
from ai_pipeline.chunker import _split_range, chunk_file, embed_text, make_doc
from ai_pipeline.clone_limits import CloneLimits, MIB, directory_bytes
from ai_pipeline.module_map import (EntryPoint, ModuleInfo, ModuleMap, build_tree_summary,
                                    deterministic_module_map, validate_paths)
from ai_pipeline.repo import _check_checkout
from ai_pipeline.clone_limits import CloneLimitError
from ai_pipeline.secrets import REDACTED, redact_secrets


# ---------------------------------------------------------------- stack_detector
def test_match_frameworks_exact_prefix_case_and_sorted():
    assert sd.match_frameworks(["React", "express", "vite"]) == ["Express", "React", "Vite"]
    assert sd.match_frameworks(["spring-boot-starter-web"]) == ["Spring Boot"]
    assert sd.match_frameworks(["spring-boot"]) == ["Spring Boot"]
    assert sd.match_frameworks(["spring"]) == []          # prefix key must not match shorter names
    assert sd.match_frameworks(["reactx"]) == []           # exact keys must not prefix-match
    assert sd.match_frameworks(["Microsoft.AspNetCore.Mvc"]) == ["ASP.NET Core"]
    assert sd.match_frameworks(["github.com/labstack/echo/v4"]) == ["Echo"]


def test_package_json_package_manager_and_language():
    pj = '{"dependencies": {"react": "1"}, "devDependencies": {"vite": "1"}}'
    r = sd.parse_package_json(pj, "app/package.json", {"app/pnpm-lock.yaml"})
    assert r == {"language": "JavaScript", "package_manager": "pnpm", "deps": ["react", "vite"]}
    assert sd.parse_package_json(pj, "package.json", {"yarn.lock"})["package_manager"] == "Yarn"
    assert sd.parse_package_json(pj, "package.json", {"bun.lockb"})["package_manager"] == "Bun"
    assert sd.parse_package_json(pj, "package.json", {"bun.lock"})["package_manager"] == "Bun"
    assert sd.parse_package_json(pj, "package.json", set())["package_manager"] == "npm"
    assert sd.parse_package_json(pj, "package.json", {"tsconfig.json"})["language"] == "TypeScript"
    ts = sd.parse_package_json('{"devDependencies": {"typescript": "5"}}', "package.json", set())
    assert ts["language"] == "TypeScript"
    # a lockfile in a different folder must not leak into this manifest
    assert sd.parse_package_json(pj, "a/package.json", {"b/yarn.lock"})["package_manager"] == "npm"


def test_requirements_parsing():
    txt = "# comment\n\nflask>=2.0  # web\n-r other.txt\nrequests[security]==2\nnumpy ; python_version>'3'\n"
    r = sd.parse_requirements(txt, "requirements.txt", set())
    assert r["deps"] == ["flask", "requests", "numpy"]
    assert (r["language"], r["package_manager"]) == ("Python", "pip")


def test_pyproject_parsing_and_package_manager():
    base = '[project]\ndependencies = ["fastapi>=0.1", "pydantic"]\n[project.optional-dependencies]\ndev = ["pytest>=8"]\n'
    r = sd.parse_pyproject(base, "pyproject.toml", set())
    assert r["deps"] == ["fastapi", "pydantic", "pytest"] and r["package_manager"] == "pip"
    poetry = '[tool.poetry]\n[tool.poetry.dependencies]\npython = "^3.11"\nDjango = "^4"\n'
    r = sd.parse_pyproject(poetry, "pyproject.toml", set())
    assert r["package_manager"] == "Poetry" and r["deps"] == ["Django"]
    assert sd.parse_pyproject("[tool.pdm]\n", "pyproject.toml", set())["package_manager"] == "PDM"
    assert sd.parse_pyproject("[tool.uv]\n", "pyproject.toml", set())["package_manager"] == "uv"


def test_other_manifest_parsers():
    assert sd.parse_pipfile('[packages]\nflask="*"\n[dev-packages]\npytest="*"\n', "Pipfile", set())["deps"] == ["flask", "pytest"]
    pom = '<project xmlns="http://maven.apache.org/POM/4.0.0"><artifactId>app</artifactId><dependencies><dependency><artifactId>spring-boot-starter</artifactId></dependency></dependencies></project>'
    assert sd.parse_pom(pom, "pom.xml", set()) == {"language": "Java", "package_manager": "Maven", "deps": ["app", "spring-boot-starter"]}
    g = sd.parse_gradle("implementation 'org.springframework.boot:spring-boot-starter:3.0'", "build.gradle", set())
    assert g["language"] == "Java" and "spring-boot-starter" in g["deps"] and "org.springframework.boot:spring-boot-starter" in g["deps"]
    assert sd.parse_gradle("x", "build.gradle.kts", set())["language"] == "Kotlin"
    assert sd.parse_gradle("apply plugin: 'kotlin'", "build.gradle", set())["language"] == "Kotlin"
    gm = "require github.com/gin-gonic/gin v1.9.0\nrequire (\n\tgithub.com/labstack/echo/v4 v4.1.0\n)\n"
    assert sd.parse_go_mod(gm, "go.mod", set())["deps"] == ["github.com/gin-gonic/gin", "github.com/labstack/echo/v4"]
    assert sd.parse_cargo('[dependencies]\ntokio="1"\n[dev-dependencies]\naxum="1"\n', "Cargo.toml", set())["deps"] == ["tokio", "axum"]
    assert sd.parse_composer('{"require":{"laravel/framework":"1"},"require-dev":{"x/y":"1"}}', "composer.json", set())["deps"] == ["laravel/framework", "x/y"]
    assert sd.parse_gemfile("source 'x'\ngem 'rails'\n  gem \"sinatra\", '1'\n", "Gemfile", set())["deps"] == ["rails", "sinatra"]
    cs = '<Project xmlns="x"><ItemGroup><PackageReference Include="Microsoft.AspNetCore.App" /></ItemGroup></Project>'
    assert sd.parse_csproj(cs, "a.csproj", set())["deps"] == ["Microsoft.AspNetCore.App"]


@pytest.mark.parametrize("name,fn", [
    ("package.json", sd.parse_package_json), ("requirements.txt", sd.parse_requirements),
    ("requirements-dev.txt", sd.parse_requirements), ("pyproject.toml", sd.parse_pyproject),
    ("Pipfile", sd.parse_pipfile), ("pom.xml", sd.parse_pom), ("build.gradle", sd.parse_gradle),
    ("build.gradle.kts", sd.parse_gradle), ("go.mod", sd.parse_go_mod), ("Cargo.toml", sd.parse_cargo),
    ("composer.json", sd.parse_composer), ("Gemfile", sd.parse_gemfile), ("x.csproj", sd.parse_csproj)])
def test_parser_for_dispatch(name, fn):
    assert sd.parser_for(name) is fn


def test_parser_for_unknown():
    assert sd.parser_for("README.md") is None
    assert sd.parser_for("requirements.md") is None


def test_detect_tech_stack_end_to_end(tmp_path):
    (tmp_path / "package.json").write_text('{"dependencies": {"react": "1"}}')
    (tmp_path / "big").mkdir()
    (tmp_path / "big" / "package.json").write_text('{"dependencies": {"vue": "1"}}' + " " * 100)
    (tmp_path / "bad").mkdir()
    (tmp_path / "bad" / "package.json").write_text("{not json")
    files = ["package.json", "big/package.json", "bad/package.json"] + [f"s{i}.py" for i in range(19)] + ["a.js"]
    res = sd.detect_tech_stack(tmp_path, files, max_manifest_bytes=60)
    assert {"path": "big/package.json", "error": "manifest too large; skipped"} in res["manifests"]
    bad = [m for m in res["manifests"] if m["path"] == "bad/package.json"][0]
    assert bad["error"] == "could not parse (JSONDecodeError)"
    ok = [m for m in res["manifests"] if m["path"] == "package.json"][0]
    assert ok["frameworks"] == ["React"] and ok["package_manager"] == "npm"
    assert res["languages"][0] == "Python" and "JavaScript" in res["languages"]
    assert res["language_file_counts"] == {"Python": 19, "JavaScript": 1}
    assert res["frameworks"] == ["React"] and res["package_managers"] == ["npm"]


def test_detect_tech_stack_language_threshold_and_manifest_limit(tmp_path):
    # 1 of 20 source files = exactly 5% -> kept; manifest language is appended when absent
    files = [f"a{i}.py" for i in range(19)] + ["x.go"]
    assert sd.detect_tech_stack(tmp_path, files)["languages"] == ["Python", "Go"]
    files = [f"a{i}.py" for i in range(20)] + ["x.go"]  # 1/21 < 5% -> dropped
    assert sd.detect_tech_stack(tmp_path, files)["languages"] == ["Python"]
    assert sd.detect_tech_stack(tmp_path, [])["languages"] == []
    for i in range(3):
        (tmp_path / f"d{i}").mkdir()
        (tmp_path / f"d{i}" / "Gemfile").write_text("gem 'rails'")
    res = sd.detect_tech_stack(tmp_path, [f"d{i}/Gemfile" for i in range(3)], max_manifests=2)
    assert len(res["manifests"]) == 2 and res["languages"] == ["Ruby"]


# ---------------------------------------------------------------- module_map
def test_build_tree_summary_collapses_deep_folders():
    files = [f"src/deep/f{i}.py" for i in range(5)] + ["README.md", "src/a.py"]
    full = build_tree_summary(files, max_lines=400)
    assert full.split("\n") == sorted(files)
    small = build_tree_summary(files, max_lines=4)
    assert "src/deep/ ... (5 files inside)" in small and "README.md" in small
    tiny = build_tree_summary(files, max_lines=2)
    assert len(tiny.split("\n")) == 2


def test_validate_paths_drops_invented_and_misplaced_paths():
    files = ["app/main.py", "app/util.py", "lib/x.py", "run.py"]
    mm = ModuleMap(project_summary="s", modules=[
        ModuleInfo(name="App", path="app/", purpose="p", key_files=["app/main.py", "lib/x.py", "ghost.py"]),
        ModuleInfo(name="Bad", path="nope", purpose="p", key_files=[]),
        ModuleInfo(name="Run", path="run.py", purpose="p", key_files=["run.py", "app/main.py"]),
        ModuleInfo(name="Pre", path="ap", purpose="p", key_files=[]),
    ], entry_points=[EntryPoint(path="run.py", reason="r"), EntryPoint(path="ghost.py", reason="r")])
    clean, warnings = validate_paths(mm, files)
    names = [m.name for m in clean.modules]
    assert names == ["App", "Run"]                      # 'Bad' and prefix-only 'Pre' dropped
    assert clean.modules[0].path == "app" and clean.modules[0].key_files == ["app/main.py"]
    assert clean.modules[1].key_files == ["run.py"]
    assert [e.path for e in clean.entry_points] == ["run.py"]
    assert len(warnings) == 6 and any("ghost.py" in w for w in warnings)
    assert any("outside module" in w for w in warnings) and any("outside file module" in w for w in warnings)


def test_deterministic_module_map():
    files = [f"core/m{i}.py" for i in range(3)] + ["web/a.js", "web/b.js", "main.py", "solo/one.py"]
    fg = nx.DiGraph()
    fg.add_nodes_from(files)
    fg.add_edge("main.py", "core/m1.py")
    fg.add_edge("core/m2.py", "core/m1.py")
    mm = deterministic_module_map(files, fg, {"languages": ["Python", "JavaScript"], "frameworks": []})
    assert [m.path for m in mm.modules] == ["core", "web"]       # biggest first; '.' and 1-file folders skipped
    assert mm.modules[0].key_files[0] == "core/m1.py"            # highest in-degree first
    assert "Folder with 3 files (Python, JavaScript project)" in mm.modules[0].purpose
    assert mm.project_summary == "Repository with 7 files (Python, JavaScript)."
    assert [e.path for e in mm.entry_points] == ["main.py", "core/m2.py"]
    # single top folder -> depth 2 grouping; frameworks take priority in the summary
    mm2 = deterministic_module_map(["a/b/x.py", "a/b/y.py", "a/c/z.py", "a/c/w.py"], nx.DiGraph(),
                                   {"languages": [], "frameworks": ["Flask"]})
    assert sorted(m.path for m in mm2.modules) == ["a/b", "a/c"]
    assert mm2.project_summary == "Repository with 4 files (Flask)."
    assert "(mixed project)" in mm2.modules[0].purpose
    assert deterministic_module_map([], nx.DiGraph(), {}).project_summary == "Repository with 0 files (unknown stack)."
    many = [f"d{i}/{j}.py" for i in range(15) for j in range(2)] + ["top/x.py"]
    assert len(deterministic_module_map(many, nx.DiGraph(), {}).modules) == 12


# ---------------------------------------------------------------- chunker
def test_split_range_windows_and_overlap():
    lines = ["x" * 9] * 10                                      # each line costs 10 chars
    out = list(_split_range(lines, 1, 10, max_chars=30))
    assert out[0] == (1, 3) and out[-1][1] == 10
    assert all(b - a + 1 <= 3 for a, b in out)
    assert list(_split_range(lines, 1, 3, max_chars=30)) == [(1, 3)]   # exactly at the limit fits
    assert list(_split_range(["y" * 100], 1, 1, max_chars=10)) == [(1, 1)]  # oversize line still emitted
    assert list(_split_range(lines, 4, 4, max_chars=30)) == [(4, 4)]
    starts = [a for a, _ in out]
    assert starts == sorted(set(starts))                           # strictly progressing


def test_embed_text_and_make_doc():
    d = make_doc("a.py", 2, 5, "body", "uid1", "Cls.run")
    assert embed_text(d) == "a.py :: Cls.run\nbody"
    assert embed_text(make_doc("a.py", 1, 1, "body")) == "a.py\nbody"
    assert d.metadata == {"file_path": "a.py", "start_line": 2, "end_line": 5, "symbol_uid": "uid1", "label": "Cls.run"}


def test_chunk_file_windows_for_unparsed_files():
    text = "\n".join(f"line number {i} with some padding text" for i in range(200))
    docs = chunk_file("notes.txt", text, None)
    assert docs and docs[0].metadata["start_line"] == 1 and docs[-1].metadata["end_line"] == 200
    assert chunk_file("tiny.txt", "hi", None) == []                # below MIN_CHUNK_CHARS
    cover = set()
    for d in docs:
        cover.update(range(d.metadata["start_line"], d.metadata["end_line"] + 1))
    assert cover == set(range(1, 201))                              # no line is lost between windows


def test_chunk_file_symbols_and_module_level():
    from ai_pipeline.parser import parse_file
    src = ("import os\nimport sys\nVALUE = compute_something_long_enough()\n\n\n"
           "class Svc:\n    '''Service class docstring that is long enough.'''\n    FLAG = True\n\n"
           "    def run(self, x):\n        total = x + 1\n        return total * 2\n\n"
           "def top(a, b):\n    def inner():\n        return 1\n    return inner() + a + b\n")
    docs = chunk_file("m.py", src, parse_file("m.py", src))
    labels = [d.metadata["label"] for d in docs]
    assert "Svc" in labels and "Svc.run" in labels and "top" in labels and "module-level" in labels
    assert "inner" not in " ".join(labels)                         # nested functions are not chunked separately
    cls = [d for d in docs if d.metadata["label"] == "Svc"][0]
    assert "def run" not in cls.page_content                       # class chunk stops at its first child
    assert [d.metadata["start_line"] for d in docs] == sorted(d.metadata["start_line"] for d in docs)
    mod = [d for d in docs if d.metadata["label"] == "module-level"][0]
    assert mod.metadata["start_line"] == 1 and "VALUE" in mod.page_content


# ---------------------------------------------------------------- clone_limits / repo
def test_clone_limits_defaults():
    cl = CloneLimits()
    assert (cl.max_disk_bytes, cl.max_checkout_bytes, cl.max_file_bytes) == (200 * MIB, 100 * MIB, 20 * MIB)
    assert (cl.memory_bytes, cl.cpu_seconds, cl.min_free_disk_bytes) == (256 * MIB, 120, 256 * MIB)
    assert MIB == 1048576


def test_directory_bytes_budget_and_symlinks(tmp_path):
    (tmp_path / "a.bin").write_bytes(b"x" * 100)
    (tmp_path / "sub").mkdir()
    (tmp_path / "sub" / "b.bin").write_bytes(b"x" * 50)
    assert directory_bytes(tmp_path, 10_000) == 150
    assert directory_bytes(tmp_path, 100) >= 100                    # stops once over budget
    assert directory_bytes(tmp_path, 149) in (100, 150)
    big = tmp_path / "big"
    big.mkdir()
    (big / "c.bin").write_bytes(b"x" * 1000)
    (tmp_path / "link").symlink_to(big, target_is_directory=True)
    assert directory_bytes(tmp_path, 10_000) == 1150                # symlinked dir is not counted twice
    assert directory_bytes(tmp_path / "missing", 10) == 0


def _entry(kind=b"blob", size=10, mode=b"100644", sha=b"abc"):
    return mode + b" " + kind + b" " + sha + b" " + str(size).encode() + b"\tpath"


def test_check_checkout_limits():
    limits = CloneLimits(max_file_bytes=100, max_checkout_bytes=150)
    _check_checkout(b"\0".join([_entry(size=100), _entry(size=50)]) + b"\0", limits)      # exactly at limits is OK
    with pytest.raises(CloneLimitError, match="a file is too large"):
        _check_checkout(_entry(size=101), limits)
    with pytest.raises(CloneLimitError, match="expanded checkout"):
        _check_checkout(b"\0".join([_entry(size=100), _entry(size=51)]), limits)
    with pytest.raises(RuntimeError, match="inspect the repository"):
        _check_checkout(b"bad entry\tpath", limits)
    _check_checkout(_entry(kind=b"commit", size=10**9), limits)                        # submodules are skipped
    _check_checkout(b"", limits)
    from ai_pipeline.config import MAX_FILES
    _check_checkout(b"\0".join([_entry(size=0)] * MAX_FILES), CloneLimits())          # exactly MAX_FILES is OK
    with pytest.raises(CloneLimitError, match="too many files"):
        _check_checkout(b"\0".join([_entry(size=0)] * (MAX_FILES + 1)), CloneLimits())


def test_github_size_estimate_guard(monkeypatch):
    import httpx
    from ai_pipeline import repo

    class R:
        def __init__(self, code, size): self.status_code, self._s = code, size
        def json(self): return {"size": self._s}
    limits = CloneLimits(max_disk_bytes=10 * 1024)
    monkeypatch.setattr(httpx, "get", lambda *a, **k: R(200, 10))                      # 10 KiB == limit: allowed
    repo._check_github_size("https://github.com/o/r", None, limits)
    monkeypatch.setattr(httpx, "get", lambda *a, **k: R(200, 11))
    with pytest.raises(CloneLimitError, match="too large"):
        repo._check_github_size("https://github.com/o/r", None, limits)
    monkeypatch.setattr(httpx, "get", lambda *a, **k: R(404, 10**9))                   # non-200: ignored
    repo._check_github_size("https://github.com/o/r", None, limits)


# ---------------------------------------------------------------- secrets
def test_uri_credential_redaction_keeps_placeholders_and_redacts_real_values():
    out, n = redact_secrets("db = postgres://admin:hunter2pass@host:5432/db")
    assert n == 1 and "hunter2pass" not in out and "admin" not in out and out.endswith("@host:5432/db")
    same, n = redact_secrets("url = postgres://${USER}:${PASS}@host/db")
    assert n == 0 and same == "url = postgres://${USER}:${PASS}@host/db"
    out, n = redact_secrets("url = postgres://${USER}:realpassword1@host/db")
    assert n == 1 and "realpassword1" not in out
    out, n = redact_secrets("url = postgres://realuser:${PASS}@host/db")
    assert n == 1 and "realuser" not in out
    out, n = redact_secrets("url = redis://:s3cretvalue@host:6379")
    assert n == 1 and "s3cretvalue" not in out
    out, n = redact_secrets("Authorization: Bearer abcDEF123456xyz")
    assert n == 1 and "abcDEF123456xyz" not in out and out.startswith("Authorization: Bearer ")
    assert redact_secrets("curl -H 'Authorization: Bearer ${TOKEN_VALUE}'")[1] == 0
    out, n = redact_secrets("Bearer abc123abc123 and Basic dXNlcjpwYXNzd29yZA==")
    assert n == 2 and REDACTED in out

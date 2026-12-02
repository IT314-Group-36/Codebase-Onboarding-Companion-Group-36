import os

import pytest

from ai_pipeline.chunker import chunk_file
from ai_pipeline.graph import build_graphs, impact, rank_files
from ai_pipeline.parser import parse_file
from ai_pipeline.pipeline import analyze_checkout
from ai_pipeline.repo import clone_repo, is_sensitive, scan_files, validate_branch, validate_repo_url
from ai_pipeline.secrets import REDACTED, redact_secrets

PY = '''import os.path as p
from .core import cfg as c, thing
from . import util

@decorator
class Svc(Base):
    def run(self, x):
        self.helper(x)
        return thing(x) + util.go()

    def helper(self, y):
        return c(y)

def top():
    def inner():
        return 1
    return inner()
'''


def test_python_symbols_imports_calls():
    pf = parse_file("pkg/svc.py", PY)
    uids = {s.uid: s for s in pf.symbols}
    assert set(uids) == {"pkg/svc.py::Svc", "pkg/svc.py::Svc.run", "pkg/svc.py::Svc.helper",
                         "pkg/svc.py::top", "pkg/svc.py::top.inner"}
    assert uids["pkg/svc.py::Svc"].start_line == 5            # decorator line included
    assert uids["pkg/svc.py::Svc.run"].kind == "method"
    assert ("helper", "self") in uids["pkg/svc.py::Svc.run"].calls and ("go", "util") in uids["pkg/svc.py::Svc.run"].calls
    assert {".core", ".", ".util", "os.path"} <= set(pf.imports)


def test_parser_records_reflection_and_event_dispatch_caveats():
    py = parse_file("pkg/registry.py", """def invoke(registry):
    return getattr(registry, 'on_order_saved')()

def on_order_saved():
    return True
""")
    assert any(call["mechanism"] == "getattr" and call["target"] == "on_order_saved"
               and call["caller_uid"] == "pkg/registry.py::invoke" for call in py.dynamic_calls)

    js = parse_file("src/events.js", """export function invoke(target, event) {
  target.dispatchEvent(event);
  return target[name]();
}
""")
    assert {call["mechanism"] for call in js.dynamic_calls} >= {"event.dispatchEvent", "computed member call"}


@pytest.mark.asyncio
async def test_embedding_quota_falls_back_to_postgres_full_text_results():
    from types import SimpleNamespace

    from ai_pipeline.embeddings import EmbeddingQuotaError
    from app.services.retrieval import hybrid_search

    class QuotaEmbedder:
        async def aembed_query(self, _query):
            raise EmbeddingQuotaError("daily quota exceeded")

    class Results:
        def __init__(self, values):
            self.values = values

        def scalars(self):
            return self

        def all(self):
            return self.values

    class Session:
        def __init__(self):
            self.calls = 0

        async def execute(self, _statement):
            self.calls += 1
            if self.calls == 1:  # PostgreSQL full-text result IDs
                return Results([19])
            return Results([SimpleNamespace(id=19, file_path="shop/payments.py", symbol_uid="pay",
                                            start_line=3, end_line=7, content="def charge_card(): ...")])

    session = Session()
    hits = await hybrid_search(session, 4, "payment logic", QuotaEmbedder())
    assert len(hits) == 1 and hits[0]["file_path"] == "shop/payments.py"
    assert session.calls == 2  # lexical query plus its result fetch; no vector query
    assert "PostgreSQL full-text search" in hits.warnings[0]


def test_js_ts_symbols_and_imports():
    js = ("import {f as g} from './b';\nconst dep = require('./dep');\nexport * from './re';\n"
          "export const a = async (x) => { g(x); };\nexport class K { m() { this.n(); } n() {} }\n"
          "const App = () => <Foo/>;\n")
    pf = parse_file("src/x.jsx", js)
    assert {s.uid for s in pf.symbols} == {"src/x.jsx::a", "src/x.jsx::K", "src/x.jsx::K.m", "src/x.jsx::K.n", "src/x.jsx::App"}
    assert pf.imports == ["./b", "./dep", "./re"]
    assert pf.bindings["g"] == ("./b", "f")
    ts = parse_file("a.ts", "export default function f(a: number): void { g(a) }\n")
    assert ts.symbols[0].name == "f" and ("g", None) in ts.symbols[0].calls
    assert parse_file("a.go", "package main") is None


def _sample_graph():
    files = {
        "pkg/__init__.py": "", "pkg/core.py": "def cfg(x):\n    return x\n\ndef thing(y):\n    return cfg(y)\n",
        "pkg/util.py": "def go():\n    return 1\n",
        "pkg/svc.py": "from .core import cfg as c, thing\nfrom . import util\n\nclass Svc:\n    def run(self, x):\n        self.helper(x)\n        return thing(x) + util.go()\n    def helper(self, y):\n        return c(y)\n",
        "web/a.js": "import {f} from './b';\nexport function a(){ return f(); }\n", "web/b.js": "export function f(){ return 1; }\n"}
    parsed = {p: parse_file(p, t) for p, t in files.items() if p.endswith((".py", ".js"))}
    return files, parsed, *build_graphs(parsed, list(files))


def test_graph_edges_and_impact():
    files, parsed, fg, sg = _sample_graph()
    assert ("pkg/svc.py", "pkg/core.py") in fg.edges and ("web/a.js", "web/b.js") in fg.edges
    assert ("pkg/svc.py::Svc.helper", "pkg/core.py::cfg") in sg.edges      # alias import: cfg as c
    assert ("pkg/svc.py::Svc.run", "pkg/svc.py::Svc.helper") in sg.edges   # self.helper()
    assert ("pkg/svc.py::Svc.run", "pkg/util.py::go") in sg.edges          # module alias util.go()
    r = impact(sg, fg, ["pkg/core.py::cfg"], [], depth=3)
    d = {s["uid"]: s["distance"] for s in r["affected_symbols"]}
    assert d == {"pkg/core.py::thing": 1, "pkg/svc.py::Svc.helper": 1, "pkg/svc.py::Svc.run": 2}
    assert impact(sg, fg, ["pkg/core.py::cfg"], [], depth=1)["affected_symbols"][-1]["distance"] == 1
    fr = impact(sg, fg, [], ["pkg/core.py"], depth=2)
    assert [f["path"] for f in fr["affected_files"]] == ["pkg/svc.py"]


def test_instance_receiver_calls_resolve_to_unique_imported_methods():
    files = {
        "pkg/api.py": """
from . import sessions

def fetch(url):
    session = sessions.Session()
    return session.request(url)
""",
        "pkg/sessions.py": """
from .adapters import HTTPAdapter

class Session:
    def request(self, url):
        return self.send(url)

    def send(self, url):
        adapter.send()
        return url

    def get_adapter(self, url):
        return HTTPAdapter()
""",
        "pkg/adapters.py": """
class HTTPAdapter:
    def send(self):
        return None
""",
    }

    parsed = {p: parse_file(p, t) for p, t in files.items()}
    _, sg = build_graphs(parsed, list(files))

    assert (
        "pkg/api.py::fetch",
        "pkg/sessions.py::Session",
    ) in sg.edges

    assert (
        "pkg/api.py::fetch",
        "pkg/sessions.py::Session.request",
    ) in sg.edges

    assert (
        "pkg/sessions.py::Session.send",
        "pkg/adapters.py::HTTPAdapter.send",
    ) in sg.edges


def test_ambiguous_instance_receiver_is_not_guessed():
    files = {
        "pkg/caller.py": """
from .one import One
from .two import Two

def run(obj):
    obj.send()
""",
        "pkg/one.py": """
class One:
    def send(self):
        pass
""",
        "pkg/two.py": """
class Two:
    def send(self):
        pass
""",
    }

    parsed = {p: parse_file(p, t) for p, t in files.items()}
    _, sg = build_graphs(parsed, list(files))

    assert not sg.edges

def test_chunks_cover_symbols_and_have_exact_lines():
    files, parsed, *_ = _sample_graph()
    text = files["pkg/svc.py"]
    chunks = chunk_file("pkg/svc.py", text, parsed["pkg/svc.py"])
    lines = text.split("\n")
    for c in chunks:
        assert c.page_content == "\n".join(lines[c.metadata["start_line"] - 1:c.metadata["end_line"]])
    labels = {c.metadata["label"] for c in chunks}
    assert {"Svc.run", "Svc.helper", "module-level"} <= labels
    big = "def huge():\n" + "\n".join(f"    x{i} = {i} * 2  # filler filler filler" for i in range(300)) + "\n"
    parts = chunk_file("big.py", big, parse_file("big.py", big))
    assert len(parts) > 1 and all(len(c.page_content) <= 1900 for c in parts)
    plain = chunk_file("notes.md", "line\n" * 200, None)
    assert plain and all(c.metadata["symbol_uid"] is None for c in plain)


def test_secret_redaction_keeps_line_numbers_and_ignores_placeholders():
    text = ('KEY = "AKIAABCDEFGHIJKLMNOP"\nGOOD = "your_api_key_here_please"\n'
            'token = "n8Qx2LmZp0aVb7RtYc3Kd9"\n-----BEGIN RSA PRIVATE KEY-----\nabc\ndef\n-----END RSA PRIVATE KEY-----\nlast = 1\n')
    out, n = redact_secrets(text)
    assert n == 3 and "AKIA" not in out and "n8Qx2" not in out and "abc" not in out
    assert "your_api_key_here_please" in out
    assert out.count("\n") == text.count("\n") and out.split("\n")[-2] == "last = 1"
    assert REDACTED in out


def test_url_and_branch_validation():
    assert validate_repo_url("https://github.com/tiangolo/fastapi.git/") == "https://github.com/tiangolo/fastapi"
    assert validate_repo_url("https://GitHub.com/Foo/Bar") == "https://github.com/foo/bar"
    for bad in ["file:///etc/passwd", "--upload-pack=x", "ssh://git@github.com/a/b", "https://evil.com/a/b",
                "https://github.com/a/b/tree/main", "/tmp"]:
        with pytest.raises(ValueError):
            validate_repo_url(bad)
    assert validate_branch("feature/x-1") == "feature/x-1" and validate_branch("") == ""
    for bad in ["--exec=x", "a..b", "-x", "a b"]:
        with pytest.raises(ValueError):
            validate_branch(bad)


def test_repository_duplicate_detection_only_aliases_the_default_branch():
    from app.api.repos import is_default_branch_alias

    assert is_default_branch_alias("", "main", "main")
    assert is_default_branch_alias("main", "", "main")
    assert not is_default_branch_alias("develop", "main", "main")
    assert not is_default_branch_alias("", "develop", "main")


@pytest.mark.parametrize(("schema", "field", "value"), [
    ("ask", "question", "     "),
    ("stream", "question", "  \n  "),
    ("search", "query", "   "),
])
def test_question_and_search_validation_rejects_whitespace_only(schema, field, value):
    from pydantic import ValidationError

    from app.schemas import AskIn, AskStreamIn, SearchIn

    model = {"ask": AskIn, "stream": AskStreamIn, "search": SearchIn}[schema]
    with pytest.raises(ValidationError):
        model.model_validate({field: value})


@pytest.mark.asyncio
async def test_removed_embedding_backend_uses_keyword_only_retrieval(monkeypatch):
    from ai_pipeline.embeddings import EmbeddingError
    from app.api import deps

    def unsupported_backend():
        raise ValueError("Unknown EMBED_BACKEND 'fastembed': use cloudflare or hash.")

    monkeypatch.setattr(deps.runtime, "get_embedder", unsupported_backend)
    fallback = deps.get_embedder_dep()
    with pytest.raises(EmbeddingError, match="PostgreSQL full-text search"):
        await fallback.aembed_query("project architecture")


@pytest.mark.asyncio
async def test_missing_embedding_credentials_do_not_break_qa_dependency(monkeypatch):
    from ai_pipeline.embeddings import EmbeddingError
    from app.api import deps

    monkeypatch.setattr(deps.runtime, "get_embedder",
                        lambda: (_ for _ in ()).throw(EmbeddingError("Cloudflare credentials missing")))
    fallback = deps.get_embedder_dep()
    with pytest.raises(EmbeddingError, match="PostgreSQL full-text search"):
        await fallback.aembed_query("project architecture")


@pytest.mark.asyncio
async def test_qa_can_generate_an_answer_when_semantic_embeddings_are_unavailable(monkeypatch):
    from langchain_core.documents import Document
    from langchain_core.runnables import RunnableLambda

    from ai_pipeline.embeddings import EmbeddingError
    from app.api import deps
    from app.services import qa
    from app.services.qa import Answer, Citation

    monkeypatch.setattr(deps.runtime, "get_embedder",
                        lambda: (_ for _ in ()).throw(ValueError("Unknown EMBED_BACKEND 'fastembed'")))
    fallback = deps.get_embedder_dep()

    class Retriever:
        def __init__(self, repo_id, embeddings, k):
            self.embeddings = embeddings
            self.last_warnings = []

        async def ainvoke(self, question):
            with pytest.raises(EmbeddingError):
                await self.embeddings.aembed_query(question)
            self.last_warnings = ["Semantic embeddings are unavailable; using PostgreSQL full-text search."]
            return [Document(page_content="def start(): return app", metadata={
                "file_path": "src/app.py", "symbol_uid": "src/app.py::start", "start_line": 1, "end_line": 1, "score": 1.0,
            })]

    class LLM:
        def with_structured_output(self, _schema, **_kwargs):
            return RunnableLambda(lambda _prompt: Answer(
                answer="The application starts in src/app.py.",
                citations=[Citation(path="src/app.py", start_line=1, end_line=1)],
            ))

    monkeypatch.setattr(qa, "PgHybridRetriever", Retriever)
    result = await qa.answer_question(LLM(), fallback, 7, "Where does the application start?")
    assert result["answer"].startswith("The application starts")
    assert result["citations"] and "PostgreSQL full-text search" in result["warnings"][0]


def test_scan_skips_symlinks_and_flags_sensitive(tmp_path):
    (tmp_path / "a.py").write_text("x=1")
    (tmp_path / ".env").write_text("S=1")
    (tmp_path / "node_modules").mkdir()
    (tmp_path / "node_modules" / "m.js").write_text("1")
    os.symlink("/etc/passwd", tmp_path / "link.txt")
    all_files, safe = scan_files(tmp_path)
    assert all_files == [".env", "a.py"] and safe == ["a.py"] and is_sensitive(".env")


def test_clone_local_returns_sha_and_failure_is_readable(git_repo, tmp_path):
    sha = clone_repo(str(git_repo), "", tmp_path / "c1")
    assert len(sha) == 40 and (tmp_path / "c1" / "README.md").exists()
    with pytest.raises(RuntimeError, match="Could not clone"):
        clone_repo(str(tmp_path / "nope"), "", tmp_path / "c2")
    with pytest.raises(RuntimeError, match="Could not clone"):
        clone_repo(str(git_repo), "no-such-branch", tmp_path / "c3")


def test_analysis_budget_keeps_important_files_not_random(git_repo):
    a = analyze_checkout(git_repo, max_chunks=100)
    assert a.report["secrets_redacted"] == 1 and a.report["sensitive_files"] == 1
    assert all("AKIA" not in c.page_content and "supersecret" not in c.page_content for c in a.chunks)
    assert a.report["import_edges"] >= 3 and a.report["call_edges"] >= 3
    small = analyze_checkout(git_repo, max_chunks=3)
    kept = {c.metadata["file_path"] for c in small.chunks}
    assert "README.md" in kept and small.report["files_dropped_by_budget"] > 0
    scores = rank_files(list(a.parsed) + ["README.md", "tests/test_x.py"], a.file_graph)
    assert scores["shop/db.py"] > scores["tests/test_x.py"]



# ---------------------------------------------------------------- github_full_name (one parser for every endpoint)

@pytest.mark.parametrize("url, expected", [
    ("https://github.com/owner/repo", "owner/repo"),
    ("https://github.com/owner/repo/", "owner/repo"),
    ("https://github.com/owner/repo.git", "owner/repo"),
    ("https://github.com/owner/my.repo-name_2", "owner/my.repo-name_2"),
    ("https://gitlab.com/owner/repo", None),                  # other hosts are not supported
    ("https://evilgithub.com/owner/repo", None),
    ("https://github.com/owner", None),                       # no repository part
    ("https://github.com/owner/repo/tree/main", None),        # not a bare repository URL
    ("https://github.com//repo", None),
    ("/tmp/some/local/clone", None),                          # a local path used in tests/demos
    ("", None),
])
def test_github_full_name(url, expected):
    from app.services.github import github_full_name
    assert github_full_name(url) == expected

def test_python_parser_records_inheritance_return_types_and_assignments():
    source = """
class BaseAdapter:
    def send(self):
        pass

class HTTPAdapter(BaseAdapter):
    def send(self):
        pass

class Session:
    def get_adapter(self, url: str) -> BaseAdapter:
        return BaseAdapter()

    def send(self, url):
        adapter = self.get_adapter(url)
        adapter.send()
"""

    pf = parse_file("pkg/example.py", source)
    symbols = {s.qualname: s for s in pf.symbols}

    assert symbols["HTTPAdapter"].bases == ("BaseAdapter",)

    assert symbols["Session.get_adapter"].return_type == "BaseAdapter"

    assert (
        "adapter",
        "get_adapter",
        "self",
    ) in symbols["Session.send"].assignments

    assert (
        "adapter",
        "send",
        "adapter",
    ) not in symbols["Session.send"].assignments

    assert ("send", "adapter") in symbols["Session.send"].calls

def test_graph_resolves_polymorphic_adapter_dispatch():
    files = {
        "pkg/adapters.py": """
class BaseAdapter:
    def send(self):
        raise NotImplementedError

class HTTPAdapter(BaseAdapter):
    def send(self):
        return self.build_response()

    def build_response(self):
        return None
""",
        "pkg/sessions.py": """
from .adapters import BaseAdapter, HTTPAdapter

class Session:
    def get_adapter(self, url: str) -> BaseAdapter:
        return HTTPAdapter()

    def send(self, request):
        adapter = self.get_adapter(request.url)
        return adapter.send()
""",
    }

    parsed = {
        path: parse_file(path, source)
        for path, source in files.items()
    }
    _, sg = build_graphs(parsed, list(files))

    assert (
        "pkg/sessions.py::Session.send",
        "pkg/sessions.py::Session.get_adapter",
    ) in sg.edges

    assert (
        "pkg/sessions.py::Session.send",
        "pkg/adapters.py::HTTPAdapter.send",
    ) in sg.edges

    assert (
        "pkg/adapters.py::HTTPAdapter.send",
        "pkg/adapters.py::HTTPAdapter.build_response",
    ) in sg.edges

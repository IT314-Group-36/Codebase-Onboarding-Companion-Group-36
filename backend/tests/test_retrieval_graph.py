from types import SimpleNamespace

import networkx as nx
import pytest
from langchain_core.documents import Document

from app.services.retrieval import expand_call_graph_docs, is_execution_flow_question


class FakeResult:
    def __init__(self, rows):
        self.rows = rows

    def all(self):
        return self.rows


class FakeSession:
    def __init__(self, rows, allowed_uids):
        self.rows = rows
        self.allowed_uids = set(allowed_uids)

    async def execute(self, _statement):
        return FakeResult([row for row in self.rows if row.symbol_uid in self.allowed_uids])


@pytest.mark.parametrize(
    "question",
    [
        "Trace the complete execution path from requests.get(url)",
        "What happens when I call requests.get(url)?",
        "Which functions does Session.request call?",
        "Show the end-to-end call chain for this request",
    ],
)
def test_execution_flow_questions_are_detected(question):
    assert is_execution_flow_question(question)


@pytest.mark.parametrize(
    "question",
    [
        "Where are payments handled?",
        "What does this project do?",
        "How do I install the dependencies?",
    ],
)
def test_ordinary_questions_do_not_trigger_graph_expansion(question):
    assert not is_execution_flow_question(question)


@pytest.mark.asyncio
async def test_call_graph_expansion_follows_callees_and_fetches_all_symbol_chunks():
    graph = nx.DiGraph()
    nodes = {
        "api.py::entry": ("api.py", "entry"),
        "service.py::send": ("service.py", "send"),
        "transport.py::dispatch": ("transport.py", "dispatch"),
        "caller.py::outer": ("caller.py", "outer"),
        "unused.py::other": ("unused.py", "other"),
    }
    for uid, (path, name) in nodes.items():
        graph.add_node(uid, path=path, name=name, qualname=name)
    graph.add_edges_from(
        [
            ("api.py::entry", "service.py::send"),
            ("service.py::send", "transport.py::dispatch"),
            ("caller.py::outer", "api.py::entry"),
        ]
    )

    base = Document(
        page_content="def entry(): send()",
        metadata={
            "file_path": "api.py",
            "symbol_uid": "api.py::entry",
            "start_line": 1,
            "end_line": 1,
            "score": 0.02,
        },
    )
    rows = [
        SimpleNamespace(file_path="api.py", symbol_uid="api.py::entry", start_line=1,
                        end_line=1, content="def entry(): send()"),
        SimpleNamespace(file_path="api.py", symbol_uid="api.py::entry", start_line=2,
                        end_line=4, content="entry helper chunk"),
        SimpleNamespace(file_path="service.py", symbol_uid="service.py::send", start_line=10,
                        end_line=20, content="def send(): dispatch()"),
        SimpleNamespace(file_path="service.py", symbol_uid="service.py::send", start_line=21,
                        end_line=30, content="send continuation chunk"),
        SimpleNamespace(file_path="transport.py", symbol_uid="transport.py::dispatch", start_line=5,
                        end_line=9, content="def dispatch(): pass"),
        SimpleNamespace(file_path="caller.py", symbol_uid="caller.py::outer", start_line=1,
                        end_line=3, content="def outer(): entry()"),
        SimpleNamespace(file_path="unused.py", symbol_uid="unused.py::other", start_line=1,
                        end_line=3, content="def other(): pass"),
    ]
    session = FakeSession(
        rows,
        allowed_uids={"api.py::entry", "service.py::send", "transport.py::dispatch"},
    )

    docs, relationships = await expand_call_graph_docs(session, 7, [base], graph, max_depth=2)

    assert docs[0] is base
    contents = [doc.page_content for doc in docs]
    assert "entry helper chunk" in contents
    assert "def send(): dispatch()" in contents
    assert "send continuation chunk" in contents
    assert "def dispatch(): pass" in contents
    assert "def outer(): entry()" not in contents
    assert "def other(): pass" not in contents
    assert "entry (api.py) -> send (service.py)" in relationships
    assert "send (service.py) -> dispatch (transport.py)" in relationships

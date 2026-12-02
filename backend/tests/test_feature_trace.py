from unittest.mock import AsyncMock, Mock

import networkx as nx
import pytest
from langchain_core.documents import Document

from app.features.feature_explorer import trace_engine
from app.features.feature_explorer.trace_engine import TracedUnit, classify_component, trace_feature
from app.models import Symbol


@pytest.mark.parametrize(("path", "name", "content", "expected"), [
    (r"WEB\Components\Menu.js", None, "", "frontend"),
    ("checkout.py", None, "@router.post('/checkout')", "api"),
    ("worker.py", None, "chain = structured_chain(prompt, model, schema)", "ai_pipeline"),
    ("orders.py", None, "id = mapped_column(primary_key=True)", "database"),
    ("checkout.py", "charge", "", "backend"),
    ("README.md", None, "", "other"),
])
def test_classification_uses_paths_content_and_symbol_presence(path, name, content, expected):
    assert classify_component(path, name, content) == expected


async def test_trace_short_circuits_on_an_empty_search(monkeypatch):
    search = AsyncMock(return_value=[])
    graphs = AsyncMock()
    session = AsyncMock()
    embedder = object()
    monkeypatch.setattr(trace_engine, "hybrid_search", search)
    monkeypatch.setattr(trace_engine, "load_graphs", graphs)

    context = await trace_feature(session, 8, "missing checkout", embedder)

    assert context.query == "missing checkout"
    assert context.units == []
    assert context.verified_files == set()
    search.assert_awaited_once_with(session, 8, "missing checkout", embedder, k=10, pool=35)
    graphs.assert_not_awaited()
    session.execute.assert_not_awaited()


async def test_trace_deduplicates_excerpts_and_indexes_resolved_symbols(monkeypatch):
    api = "app/api/checkout.py"
    service = "app/services/payments.py"
    api_symbol = Symbol(uid=f"{api}::checkout", file_path=api, qualname="checkout", signature="checkout(cart)")
    service_symbol = Symbol(uid=f"{service}::charge", file_path=service, qualname="charge", signature="charge(total)")
    hit = {
        "file_path": api, "symbol_uid": api_symbol.uid, "start_line": 10, "end_line": 14,
        "score": 0.8, "content": "return charge(cart.total)",
    }
    file_graph = nx.DiGraph([(api, service)])
    symbol_graph = nx.DiGraph([(api_symbol.uid, service_symbol.uid)])
    monkeypatch.setattr(trace_engine, "hybrid_search", AsyncMock(return_value=[hit]))
    monkeypatch.setattr(trace_engine, "load_graphs", AsyncMock(return_value=(file_graph, symbol_graph)))
    charge = Document(
        page_content="def charge(total): ...",
        metadata={"file_path": service, "symbol_uid": service_symbol.uid, "start_line": 5, "end_line": 9},
    )
    notes = Document(page_content="Checkout notes", metadata={"file_path": "README.md"})

    async def expand(session, repo_id, docs, graph, **limits):
        assert repo_id == 8
        assert graph is symbol_graph
        assert docs[0].page_content == hit["content"]
        assert docs[0].metadata["symbol_uid"] == api_symbol.uid
        return [charge, docs[0], docs[0], notes, Document(page_content="No source path")], {}

    monkeypatch.setattr(trace_engine, "expand_call_graph_docs", expand)
    session = AsyncMock()
    session.execute.return_value = Mock(scalars=Mock(return_value=[api_symbol, service_symbol]))

    context = await trace_feature(session, 8, "checkout", object())

    assert [unit.file_path for unit in context.units] == [api, service, "README.md"]
    assert context.verified_files == {api, service, "README.md"}
    assert context.units[0].signature == "checkout(cart)"
    assert context.units[0].score == 0.8
    assert context.units[1].symbol_name == "charge"
    assert context.units[2] == TracedUnit("README.md", None, None, "other", 1, 1, 0.0, "Checkout notes")
    assert context.symbols_by_uid == {api_symbol.uid: api_symbol, service_symbol.uid: service_symbol}
    assert context.symbols_by_file == {api: [api_symbol], service: [service_symbol]}
    assert context.chunks_by_file == {unit.file_path: [unit] for unit in context.units}
    assert context.call_edges == [(api_symbol.uid, service_symbol.uid)]
    assert context.call_edge_set == set(context.call_edges)
    assert context.import_edges == [(api, service)]
    assert context.import_edge_set == set(context.import_edges)


def test_trace_order_prefers_dependencies_without_getting_stuck_in_cycles():
    caller = TracedUnit("worker.py", "caller", "caller", "backend", 5, 6, 0.2, "")
    callee = TracedUnit("api.py", "callee", "callee", "api", 1, 2, 0.9, "")
    high_priority = TracedUnit("web.jsx", None, None, "frontend", 1, 2, 0.9, "")
    next_excerpt = TracedUnit("web.jsx", None, None, "frontend", 10, 11, 0.9, "")
    imports = nx.DiGraph([("worker.py", "api.py"), ("api.py", "worker.py"), ("worker.py", "worker.py")])
    calls = nx.DiGraph([("caller", "callee"), ("callee", "caller"), ("caller", "caller"), ("caller", "unretrieved")])

    ordered, call_edges, import_edges = trace_engine._order_units(
        [callee, next_excerpt, caller, high_priority], imports, calls,
    )

    assert ordered == [high_priority, next_excerpt, caller, callee]
    assert set(call_edges) == {("caller", "callee"), ("callee", "caller"), ("caller", "caller")}
    assert set(import_edges) == {("worker.py", "api.py"), ("api.py", "worker.py")}

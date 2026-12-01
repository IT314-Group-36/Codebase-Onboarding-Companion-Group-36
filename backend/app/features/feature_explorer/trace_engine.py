"""Feature Trace Engine: hybrid retrieval + static call/import graph tracing for Feature Explorer."""
from dataclasses import dataclass, field

import networkx as nx
from langchain_core.documents import Document
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Symbol
from app.services.graph_service import load_graphs
from app.services.retrieval import expand_call_graph_docs, hybrid_search

LAYER_ORDER = {
    "frontend": 0,
    "api": 1,
    "backend": 2,
    "ai_pipeline": 3,
    "database": 4,
    "other": 5,
}


@dataclass
class TracedUnit:
    file_path: str
    symbol_uid: str | None
    symbol_name: str | None
    component_type: str
    start_line: int
    end_line: int
    score: float
    content: str
    signature: str = ""


@dataclass
class TraceContext:
    query: str
    units: list[TracedUnit] = field(default_factory=list)
    call_edges: list[tuple[str, str]] = field(default_factory=list)
    import_edges: list[tuple[str, str]] = field(default_factory=list)
    verified_files: set[str] = field(default_factory=set)
    symbols_by_uid: dict[str, Symbol] = field(default_factory=dict)
    symbols_by_file: dict[str, list[Symbol]] = field(default_factory=dict)
    chunks_by_file: dict[str, list[TracedUnit]] = field(default_factory=dict)
    call_edge_set: set[tuple[str, str]] = field(default_factory=set)
    import_edge_set: set[tuple[str, str]] = field(default_factory=set)


def classify_component(file_path: str, symbol_name: str | None = None, content: str = "") -> str:
    """Classify a file/symbol into an architectural layer using deterministic path and content signals."""
    p = file_path.lower().replace("\\", "/")
    sym = (symbol_name or "").lower()
    snippet = content[:600].lower()

    if any(tok in p for tok in ("frontend/", "/components/", "/pages/", "/hooks/", "/context/", "/layouts/")) or p.endswith(
        (".jsx", ".tsx", ".vue", ".svelte", ".css", ".html")
    ):
        return "frontend"
    if any(tok in p for tok in ("/api/", "routes", "router", "endpoints", "controllers")) or "@router." in snippet or "@app." in snippet:
        return "api"
    if any(tok in p for tok in ("ai_pipeline/", "llm", "embed", "retriev", "prompt", "langchain")) or "structured_chain" in snippet:
        return "ai_pipeline"
    if any(tok in p for tok in ("models.py", "/db/", "alembic/", "migration", "repository.py", "schema.sql")) or (
        "mapped_column" in snippet or "select(" in snippet or "create table" in snippet
    ):
        return "database"
    if any(tok in p for tok in ("backend/", "/services/", "/core/", "/features/", "/app/", "src/", "lib/")) or sym:
        return "backend"
    return "other"


def _order_units(
    units: list[TracedUnit],
    file_graph: nx.DiGraph,
    symbol_graph: nx.DiGraph,
) -> tuple[list[TracedUnit], list[tuple[str, str]], list[tuple[str, str]]]:
    """Order traced units into an execution-friendly sequence using verified call/import edges and layer order."""
    call_edges: list[tuple[str, str]] = []
    import_edges: list[tuple[str, str]] = []

    present_uids = {u.symbol_uid for u in units if u.symbol_uid}
    present_files = {u.file_path for u in units}

    for src, dst in symbol_graph.edges():
        if src in present_uids and dst in present_uids:
            call_edges.append((src, dst))

    for src, dst in file_graph.edges():
        if src in present_files and dst in present_files and src != dst:
            import_edges.append((src, dst))

    # Build a DAG over unit indices to topologically sort connected units while respecting layer order.
    dag = nx.DiGraph()
    for idx in range(len(units)):
        dag.add_node(idx)

    uid_to_indices: dict[str, list[int]] = {}
    file_to_indices: dict[str, list[int]] = {}
    for idx, u in enumerate(units):
        if u.symbol_uid:
            uid_to_indices.setdefault(u.symbol_uid, []).append(idx)
        file_to_indices.setdefault(u.file_path, []).append(idx)

    for src_uid, dst_uid in call_edges:
        for i in uid_to_indices.get(src_uid, []):
            for j in uid_to_indices.get(dst_uid, []):
                if i != j and not nx.has_path(dag, j, i):
                    dag.add_edge(i, j)

    for src_file, dst_file in import_edges:
        for i in file_to_indices.get(src_file, []):
            for j in file_to_indices.get(dst_file, []):
                if i != j and not nx.has_path(dag, j, i):
                    dag.add_edge(i, j)

    def _priority(idx: int) -> tuple[int, float, str, int]:
        u = units[idx]
        return (LAYER_ORDER.get(u.component_type, 5), -u.score, u.file_path, u.start_line)

    try:
        ordered_indices = list(nx.lexicographical_topological_sort(dag, key=_priority))
    except nx.NetworkXUnfeasible:
        ordered_indices = sorted(range(len(units)), key=_priority)

    return [units[i] for i in ordered_indices], call_edges, import_edges


async def trace_feature(session: AsyncSession, repo_id: int, query: str, embedder) -> TraceContext:
    """Retrieve relevant code chunks and trace call/import relationships for a feature query."""
    hits = await hybrid_search(session, repo_id, query, embedder, k=10, pool=35)
    if not hits:
        return TraceContext(query=query)

    docs = [
        Document(
            page_content=h["content"],
            metadata={k: h[k] for k in ("file_path", "symbol_uid", "start_line", "end_line", "score")},
        )
        for h in hits
    ]

    file_graph, symbol_graph = await load_graphs(session, repo_id)
    expanded_docs, _ = await expand_call_graph_docs(
        session,
        repo_id,
        docs,
        symbol_graph,
        max_depth=3,
        max_symbols=14,
        max_extra_chunks=12,
        max_extra_chars=24_000,
    )

    retrieved_files = sorted({d.metadata["file_path"] for d in expanded_docs if d.metadata.get("file_path")})
    symbol_rows = list(
        (
            await session.execute(
                select(Symbol).where(Symbol.repo_id == repo_id, Symbol.file_path.in_(retrieved_files))
            )
        ).scalars()
    )

    symbols_by_uid = {s.uid: s for s in symbol_rows}
    symbols_by_file: dict[str, list[Symbol]] = {}
    for s in symbol_rows:
        symbols_by_file.setdefault(s.file_path, []).append(s)

    units: list[TracedUnit] = []
    seen_keys: set[tuple] = set()
    for d in expanded_docs:
        fp = d.metadata.get("file_path")
        if not fp:
            continue
        uid = d.metadata.get("symbol_uid")
        sl = int(d.metadata.get("start_line") or 1)
        el = int(d.metadata.get("end_line") or sl)
        key = (fp, uid, sl, el)
        if key in seen_keys:
            continue
        seen_keys.add(key)

        sym_obj = symbols_by_uid.get(uid) if uid else None
        sym_name = sym_obj.qualname if sym_obj else None
        sig = sym_obj.signature if sym_obj else ""
        comp = classify_component(fp, sym_name, d.page_content or "")
        units.append(
            TracedUnit(
                file_path=fp,
                symbol_uid=uid,
                symbol_name=sym_name,
                component_type=comp,
                start_line=sl,
                end_line=el,
                score=float(d.metadata.get("score") or 0.0),
                content=d.page_content or "",
                signature=sig,
            )
        )

    ordered_units, call_edges, import_edges = _order_units(units, file_graph, symbol_graph)

    chunks_by_file: dict[str, list[TracedUnit]] = {}
    for u in ordered_units:
        chunks_by_file.setdefault(u.file_path, []).append(u)

    return TraceContext(
        query=query,
        units=ordered_units,
        call_edges=call_edges,
        import_edges=import_edges,
        verified_files=set(retrieved_files),
        symbols_by_uid=symbols_by_uid,
        symbols_by_file=symbols_by_file,
        chunks_by_file=chunks_by_file,
        call_edge_set=set(call_edges),
        import_edge_set=set(import_edges),
    )


def verify_step_connection(ctx: TraceContext, curr_file: str, curr_uid: str | None, next_file: str, next_uid: str | None) -> tuple[bool, str | None]:
    """Check whether a verified static call or import edge supports the transition between two steps."""
    if curr_uid and next_uid and (curr_uid, next_uid) in ctx.call_edge_set:
        return True, f"Verified call edge: {curr_uid} -> {next_uid}"
    if (curr_file, next_file) in ctx.import_edge_set:
        return True, f"Verified import edge: {curr_file} imports {next_file}"
    if curr_file == next_file:
        return True, f"Same-file execution flow within {curr_file}"
    return False, None

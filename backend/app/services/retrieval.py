"""Hybrid retrieval over pgvector + Postgres full-text, fused with Reciprocal Rank Fusion."""
import re
from typing import Any

import networkx as nx
from langchain_core.callbacks import AsyncCallbackManagerForRetrieverRun, CallbackManagerForRetrieverRun
from langchain_core.documents import Document
from langchain_core.retrievers import BaseRetriever
from pydantic import Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ai_pipeline.embeddings import EmbeddingError, EmbeddingQuotaError
from app.db.session import SessionLocal
from app.models import Chunk

_STOP = {"the", "and", "for", "are", "how", "what", "where", "which", "does", "that", "this", "with", "from",
         "into", "about", "when", "who", "why", "can", "was", "were", "has", "have", "not", "you", "your", "its",
         "there", "their", "they", "them", "than", "then", "will", "would", "should", "could", "is", "it", "of",
         "in", "on", "to", "a", "an", "do", "i", "we"}


def fts_query(text: str) -> str | None:
    """OR-query from the question's meaningful words (plainto_tsquery would AND them and match nothing)."""
    words = [w for w in re.findall(r"[A-Za-z0-9_]+", text.lower()) if len(w) >= 3 and w not in _STOP]
    return " | ".join(dict.fromkeys(words)) or None


_EXECUTION_FLOW_RE = re.compile(
    r"\b(?:trace|tracing|execution path|call path|call chain|call graph|"
    r"end[- ]to[- ]end|complete (?:execution )?flow|full (?:execution )?flow|"
    r"step[- ]by[- ]step|sequence of calls|what happens when i call|"
    r"when (?:i|we|you) call)\b"
    r"|\b(?:what|which|how)\b.{0,100}\b(?:calls?|invokes?|delegates to|uses?)\b",
    re.IGNORECASE,
)

_MAX_CALL_GRAPH_SEEDS = 4
_MAX_CALL_GRAPH_SYMBOLS = 12
_MAX_CALL_GRAPH_DEPTH = 3
_MAX_CALL_GRAPH_RELATIONSHIPS = 40
_MAX_CALL_GRAPH_EXTRA_CHUNKS = 16
_MAX_CALL_GRAPH_EXTRA_CHARS = 30_000


def is_execution_flow_question(question: str) -> bool:
    """Whether a question benefits from following caller -> callee relationships."""
    return bool(_EXECUTION_FLOW_RE.search(" ".join(question.split())))


def _symbol_label(symbol_graph: nx.DiGraph, uid: str) -> str:
    data = symbol_graph.nodes[uid]
    name = data.get("qualname") or data.get("name") or uid
    path = data.get("path") or "unknown file"
    return f"{name} ({path})"


async def expand_call_graph_docs(
    session: AsyncSession,
    repo_id: int,
    docs: list[Document],
    symbol_graph: nx.DiGraph,
    *,
    max_depth: int = _MAX_CALL_GRAPH_DEPTH,
    max_symbols: int = _MAX_CALL_GRAPH_SYMBOLS,
    max_extra_chunks: int = _MAX_CALL_GRAPH_EXTRA_CHUNKS,
    max_extra_chars: int = _MAX_CALL_GRAPH_EXTRA_CHARS,
) -> tuple[list[Document], list[str]]:
    """Add bounded callee chunks while preserving all original hybrid hits.

    Static call edges point from caller to callee. Chunks for one symbol share a
    symbol_uid, so all indexed chunks for reachable symbols can be included.
    """
    seed_scores: dict[str, float] = {}
    for doc in docs:
        uid = doc.metadata.get("symbol_uid")
        if uid and symbol_graph.has_node(uid):
            score = float(doc.metadata.get("score") or 0.0)
            seed_scores[uid] = max(score, seed_scores.get(uid, 0.0))

    seeds = list(seed_scores)[:_MAX_CALL_GRAPH_SEEDS]
    if not seeds or max_depth < 1 or max_symbols < 1:
        return docs, []

    ordered_uids = list(seeds)
    uid_depth = {uid: 0 for uid in seeds}
    uid_parent: dict[str, str] = {}
    visited = set(seeds)
    frontier = list(seeds)
    relationships: list[tuple[str, str]] = []
    seen_edges: set[tuple[str, str]] = set()

    for depth in range(1, max_depth + 1):
        next_frontier = []
        for caller in frontier:
            for callee in sorted(symbol_graph.successors(caller)):
                edge = (caller, callee)
                if edge not in seen_edges and len(relationships) < _MAX_CALL_GRAPH_RELATIONSHIPS:
                    relationships.append(edge)
                    seen_edges.add(edge)

                if callee in visited or len(ordered_uids) >= max_symbols:
                    continue
                visited.add(callee)
                ordered_uids.append(callee)
                uid_depth[callee] = depth
                uid_parent[callee] = caller
                next_frontier.append(callee)
        frontier = next_frontier
        if not frontier or len(ordered_uids) >= max_symbols:
            break

    rows = (
        await session.execute(
            select(
                Chunk.file_path,
                Chunk.symbol_uid,
                Chunk.start_line,
                Chunk.end_line,
                Chunk.content,
            )
            .where(Chunk.repo_id == repo_id, Chunk.symbol_uid.in_(ordered_uids))
            .order_by(Chunk.symbol_uid, Chunk.start_line, Chunk.end_line)
        )
    ).all()

    existing = {
        (
            doc.metadata.get("file_path"),
            doc.metadata.get("symbol_uid"),
            doc.metadata.get("start_line"),
            doc.metadata.get("end_line"),
        )
        for doc in docs
    }
    rows_by_uid: dict[str, list] = {uid: [] for uid in ordered_uids}
    for row in rows:
        rows_by_uid.setdefault(row.symbol_uid, []).append(row)

    extra_docs: list[Document] = []
    extra_chars = 0
    seed_score = max(seed_scores.values(), default=0.0)
    propagated_scores = dict(seed_scores)
    for uid in ordered_uids:
        if uid not in propagated_scores:
            parent = uid_parent[uid]
            propagated_scores[uid] = propagated_scores.get(parent, seed_score) * 0.5
        for row in rows_by_uid.get(uid, []):
            key = (row.file_path, row.symbol_uid, row.start_line, row.end_line)
            if key in existing or len(extra_docs) >= max_extra_chunks:
                continue
            content = row.content or ""
            if extra_chars + len(content) > max_extra_chars:
                continue
            extra_docs.append(
                Document(
                    page_content=content,
                    metadata={
                        "file_path": row.file_path,
                        "symbol_uid": row.symbol_uid,
                        "start_line": row.start_line,
                        "end_line": row.end_line,
                        "score": round(propagated_scores[uid], 5),
                    },
                )
            )
            existing.add(key)
            extra_chars += len(content)

    graph_lines = [
        f"{_symbol_label(symbol_graph, caller)} -> {_symbol_label(symbol_graph, callee)}"
        for caller, callee in relationships
    ]
    return docs + extra_docs, graph_lines


class HybridSearchHits(list):
    """List-compatible retrieval results with request-local fallback warnings."""

    def __init__(self, hits=(), warnings=()):
        super().__init__(hits)
        self.warnings = list(warnings)


async def hybrid_search(session: AsyncSession, repo_id: int, query: str, embedder, k: int = 8, pool: int = 30) -> list[dict]:
    warning = None
    try:
        qvec = await embedder.aembed_query(query)
    except (EmbeddingError, EmbeddingQuotaError) as error:
        warning = ("Semantic embeddings are unavailable; these results are keyword-matched using PostgreSQL "
                   f"full-text search. ({error})")
        qvec = None

    if qvec is not None:
        vec_ids = (await session.execute(
            select(Chunk.id).where(Chunk.repo_id == repo_id)
            .order_by(Chunk.embedding.cosine_distance(qvec)).limit(pool))).scalars().all()
    else:
        vec_ids = []
    score: dict[int, float] = {}
    for rank, cid in enumerate(vec_ids, 1):
        score[cid] = score.get(cid, 0.0) + 1.0 / (60 + rank)
    q = fts_query(query)
    if q:
        tsq = func.to_tsquery("simple", q)
        fts_ids = (await session.execute(
            select(Chunk.id).where(Chunk.repo_id == repo_id, Chunk.content_tsv.op("@@")(tsq))
            .order_by(func.ts_rank_cd(Chunk.content_tsv, tsq).desc()).limit(pool))).scalars().all()
        for rank, cid in enumerate(fts_ids, 1):
            score[cid] = score.get(cid, 0.0) + 1.0 / (60 + rank)
    top = sorted(score, key=score.get, reverse=True)[:k]
    if not top:
        return HybridSearchHits(warnings=[warning] if warning else [])
    rows = (await session.execute(
        select(Chunk.id, Chunk.file_path, Chunk.symbol_uid, Chunk.start_line, Chunk.end_line, Chunk.content)
        .where(Chunk.id.in_(top)))).all()
    by_id = {r.id: r for r in rows}
    hits = [{"file_path": by_id[i].file_path, "symbol_uid": by_id[i].symbol_uid, "start_line": by_id[i].start_line,
             "end_line": by_id[i].end_line, "content": by_id[i].content, "score": round(score[i], 5)}
            for i in top if i in by_id]
    return HybridSearchHits(hits, [warning] if warning else [])


class PgHybridRetriever(BaseRetriever):
    """LangChain retriever over OUR pgvector + full-text SQL (hybrid_search above is unchanged).

    Use it like any retriever: `docs = await PgHybridRetriever(repo_id=1, embeddings=emb, k=8).ainvoke(question)`.
    Document.metadata: file_path, symbol_uid, start_line, end_line, score.
    """
    repo_id: int
    embeddings: Any
    k: int = 8
    last_warnings: list[str] = Field(default_factory=list, exclude=True)

    def _get_relevant_documents(self, query: str, *, run_manager: CallbackManagerForRetrieverRun) -> list[Document]:
        raise NotImplementedError("Database access is async: use `await retriever.ainvoke(query)`.")

    async def _aget_relevant_documents(self, query: str, *, run_manager: AsyncCallbackManagerForRetrieverRun) -> list[Document]:
        async with SessionLocal() as session:
            hits = await hybrid_search(session, self.repo_id, query, self.embeddings, k=self.k)
        self.last_warnings = hits.warnings
        return [Document(page_content=h["content"],
                         metadata={**{k: h[k] for k in ("file_path", "symbol_uid", "start_line", "end_line", "score")},
                                   "warnings": hits.warnings})
                for h in hits]


def doc_to_hit(doc: Document) -> dict:
    """Document -> the JSON shape the API has always returned."""
    return {**{k: doc.metadata[k] for k in ("file_path", "symbol_uid", "start_line", "end_line")},
            "content": doc.page_content, "score": doc.metadata["score"]}

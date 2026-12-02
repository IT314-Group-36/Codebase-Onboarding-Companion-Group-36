"""Indexing job: clone -> analyze -> embed -> save (one atomic swap) -> describe (LLM, with fallback).

Blocking work (git, tree-sitter, embeddings) runs in threads; DB and LLM calls are async."""
import asyncio
import hashlib
import logging
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from itertools import islice
from pathlib import Path

from sqlalchemy import delete, insert, select, update

from ai_pipeline.chunker import embed_text
from ai_pipeline.clone_limits import CloneLimitError, CloneLimits
from ai_pipeline.module_map import deterministic_module_map, generate_module_map
from ai_pipeline.parser import language_of
from ai_pipeline.pipeline import analyze_checkout
from ai_pipeline.repo import clone_repo, safe_rmtree, validate_branch, validate_repo_url
from ai_pipeline.stack_detector import EXT_LANG
from ai_pipeline.summary import RETRIEVAL_QUERIES, format_context, generate_summary
from app.core.config import get_settings
from app.core.security import SecurityConfigError, TokenDecryptError, decrypt_token
from app.db.session import SessionLocal
from app.models import Chunk, Edge, Explanation, File, Repository, Symbol, User
from app.services.errors import PublicError, new_reference, public_error_message
from app.services.limits import storage_full_message, total_chunks
from app.services.retrieval import PgHybridRetriever
from app.services.storage import check_storage_budget, chunk_reservation_bytes, lock_storage

log = logging.getLogger(__name__)

def _content_hash(text: str, embedder_key: str) -> str:
    """Hash chunk text together with the embedding configuration."""
    return hashlib.sha256(f"{embedder_key}\\0{text}".encode("utf-8")).hexdigest()


def _plan_embeddings(texts, cached, embedder_key):
    """Return hashes and unique texts that still need embedding."""
    hashes = [_content_hash(text, embedder_key) for text in texts]
    todo_texts, todo_hashes, seen = [], [], set()

    for text, content_hash in zip(texts, hashes, strict=True):
        if content_hash not in cached and content_hash not in seen:
            seen.add(content_hash)
            todo_texts.append(text)
            todo_hashes.append(content_hash)

    return hashes, todo_texts, todo_hashes


def _assemble_vectors(hashes, cached, fresh):
    """Restore vectors to the original chunk order."""
    vectors = []
    for content_hash in hashes:
        vector = cached.get(content_hash)
        if vector is None:
            vector = fresh.get(content_hash)
        if vector is None:
            raise ValueError(f"Missing embedding for chunk hash {content_hash}")
        vectors.append(vector)
    return vectors




def _take(iterator, count: int) -> list:
    """Pull a bounded slice from a blocking embedding iterator without leaking StopIteration."""
    return list(islice(iterator, count))


async def _update(repo_id: int, **fields) -> None:
    async with SessionLocal() as s:
        await s.execute(update(Repository).where(Repository.id == repo_id).values(**fields))
        await s.commit()


async def _embed_all(texts: list[str], embedder, batch_size: int, on_progress) -> list[list[float]]:
    """Embed `texts` and return vectors in the ORIGINAL order.

    Texts are embedded longest-first: a batch is padded to its longest text, so batching similar lengths together
    wastes far less compute, and the slow batches run first so the progress bar does not stall at the end.
    `on_progress(done, total)` is awaited after every batch.
    """
    total = len(texts)
    order = sorted(range(total), key=lambda i: len(texts[i]), reverse=True)
    ordered = [texts[i] for i in order]
    vectors: list[list[float]] = []
    if hasattr(embedder, "iter_embed_documents"):
        # Optional hook: an embedder that streams vectors from one long-lived job (none of the built-in ones do); consume it in
        # bounded slices so the UI gets progress without restarting workers per batch.
        iterator = iter(embedder.iter_embed_documents(ordered))
        # A generator must never be advanced and closed from two threads at once ("generator already executing").
        # If the job is cancelled mid-batch, the batch keeps running in its thread, so next() and close() share ONE
        # thread: close() then simply queues behind the batch in flight.
        loop = asyncio.get_running_loop()
        gen_thread = ThreadPoolExecutor(max_workers=1, thread_name_prefix="embed-iter")
        try:
            while True:
                batch_vectors = await loop.run_in_executor(gen_thread, _take, iterator, batch_size)
                if not batch_vectors:
                    break
                vectors.extend(batch_vectors)
                await on_progress(len(vectors), total)
        finally:
            close = getattr(iterator, "close", None)      # lets a streaming embedder release its resources if we bail out early
            if close:
                gen_thread.submit(close)                  # runs after any in-flight batch; never blocks the event loop
            gen_thread.shutdown(wait=False)
    else:
        for start in range(0, total, batch_size):
            end = min(start + batch_size, total)
            vectors.extend(await embedder.aembed_documents(ordered[start:end]))
            await on_progress(end, total)
    restored: list = [None] * total
    for pos, original_index in enumerate(order):
        restored[original_index] = vectors[pos]
    return restored


async def _bulk(session, model, rows: list[dict], size: int = 500) -> None:
    for i in range(0, len(rows), size):
        await session.execute(insert(model), rows[i:i + size])


async def _save(
    repo_id: int,
    sha: str,
    a,
    vectors: list[list[float]],
    hashes: list[str] | None = None,
    embedded_chunks: int | None = None,
    reused_chunks: int | None = None,
) -> None:
    """Replace the repo's data atomically: readers keep seeing the old index until this commits."""
    from pathlib import PurePosixPath

    hashes = hashes if hashes is not None else [None] * len(vectors)
    report = {
        **a.report,
        "embedded_chunks": embedded_chunks if embedded_chunks is not None else len(vectors),
        "reused_chunks": reused_chunks if reused_chunks is not None else 0,
    }
    async with SessionLocal() as s, s.begin():
        await lock_storage(s)
        used_elsewhere = await total_chunks(s, exclude_repo_id=repo_id)
        if used_elsewhere + len(a.chunks) > get_settings().max_total_chunks:
            raise PublicError(storage_full_message(used_elsewhere, len(a.chunks)))
        await check_storage_budget(s, sum(chunk_reservation_bytes(c.page_content) for c in a.chunks),
                                   replace_chunk_repo=repo_id)
        for m in (Chunk, Edge, Symbol, File, Explanation):      # cached explanations describe the old code
            await s.execute(delete(m).where(m.repo_id == repo_id))
        safe = set(a.safe_files)
        await _bulk(s, File, [{"repo_id": repo_id, "path": p, "size": a.file_sizes.get(p, 0), "sensitive": p not in safe,
                               "language": EXT_LANG.get(PurePosixPath(p).suffix.lower()) or language_of(p)}
                              for p in a.all_files])
        await _bulk(s, Symbol, [{"repo_id": repo_id, "uid": sym.uid, "file_path": sym.path, "name": sym.name,
                                 "qualname": sym.qualname, "kind": sym.kind, "start_line": sym.start_line,
                                 "end_line": sym.end_line, "signature": sym.signature}
                                for pf in a.parsed.values() for sym in pf.symbols])
        edges = [{"repo_id": repo_id, "kind": "imports", "src": x, "dst": y} for x, y in a.file_graph.edges]
        edges += [{"repo_id": repo_id, "kind": "calls", "src": x, "dst": y} for x, y in a.symbol_graph.edges]
        all_symbols = [sym for parsed_file in a.parsed.values() for sym in parsed_file.symbols]
        for parsed_file in a.parsed.values():
            for dynamic_call in parsed_file.dynamic_calls:
                caller_uid = dynamic_call["caller_uid"]
                if not caller_uid:
                    continue
                target = dynamic_call["target"]
                matching_targets = [sym for sym in all_symbols if target and target in (sym.name, sym.qualname)]
                if matching_targets:
                    edges.extend({"repo_id": repo_id, "kind": "dynamic", "src": sym.uid, "dst": caller_uid}
                                 for sym in matching_targets)
                else:
                    # A self-edge records a dynamic call site whose runtime target is unknown.
                    edges.append({"repo_id": repo_id, "kind": "dynamic", "src": caller_uid, "dst": caller_uid})
        await _bulk(s, Edge, edges)
        await _bulk(s, Chunk, [{"repo_id": repo_id, "file_path": c.metadata["file_path"], "symbol_uid": c.metadata["symbol_uid"],
                                "start_line": c.metadata["start_line"], "end_line": c.metadata["end_line"],
                                "content": c.page_content, "content_hash": h, "embedding": v}
                               for c, v, h in zip(a.chunks, vectors, hashes, strict=True)], size=1000)
        await s.execute(update(Repository).where(Repository.id == repo_id).values(
            commit_sha=sha, tech_stack=a.tech_stack, index_report=report, stage="describing"))


async def _describe(repo_id: int, root: Path, a, llm, embedder) -> tuple[dict, dict | None, list[str]]:
    warnings: list[str] = []
    module_map = summary = None
    if llm is None:
        warnings.append("No LLM API key is set (LLM_API_KEY): used the deterministic module map and skipped the summary.")
    else:
        try:
            module_map, w = await generate_module_map(llm, root, a.all_files, a.tech_stack, a.file_graph)
            warnings += w
        except Exception:  # noqa: BLE001
            log.exception("module-map LLM step failed for repo %s", repo_id)      # details stay in the server log
            warnings.append("The AI module-map step failed; used the deterministic module map.")
        try:
            retriever = PgHybridRetriever(repo_id=repo_id, embeddings=embedder, k=3)
            docs = [d for q in RETRIEVAL_QUERIES for d in await retriever.ainvoke(q)]
            summary, w = await generate_summary(llm, root, a.all_files, a.tech_stack, format_context(docs))
            warnings += w
        except Exception:  # noqa: BLE001
            log.exception("summary LLM step failed for repo %s", repo_id)
            warnings.append("The AI summary step failed; the summary was skipped.")
    if module_map is None:
        module_map = deterministic_module_map(a.all_files, a.file_graph, a.tech_stack)
    return module_map.model_dump(), (summary.model_dump() if summary else None), warnings


async def _saved_token(repo_id: int) -> str | None:
    """The repo owner's GitHub token (stored encrypted at sign-in), or None if there is none."""
    async with SessionLocal() as s:
        repo = await s.get(Repository, repo_id)
        user = await s.get(User, repo.owner_id) if repo is not None and repo.owner_id is not None else None
        cipher = user.encrypted_access_token if user is not None else None
    if not cipher:
        return None
    try:
        return decrypt_token(cipher)
    except (TokenDecryptError, SecurityConfigError) as e:
        raise PublicError("Could not clone the repo: your saved GitHub sign-in can no longer be used. "
                          "Sign in with GitHub again, then retry.") from e


def _explain_failure_with_token(err: str) -> str:
    """Fixed message for a failed clone with the saved token. The raw Git output goes to the server log only."""
    log.warning("clone with the saved GitHub token failed: %s", err[:2000])
    low = err.lower()
    if "authentication failed" in low or "invalid username" in low or "bad credentials" in low:
        head = "Could not clone the repo: GitHub rejected your saved sign-in. Sign in with GitHub again, then retry."
    else:
        head = ("Could not clone the repo with your GitHub account. If it is private, check the URL and that your account "
                "can access it (for an organization's repo, an owner may need to approve this app on GitHub).")
    return head


async def _clone(repo_id: int, url: str, branch: str, dest: Path, pasted_token: str | None) -> str:
    """Clone with the pasted token if given. Otherwise try anonymously first (public repos, and a revoked saved token
    can never break them), and only if that fails use the owner's saved GitHub token (private repos)."""
    cfg = get_settings()
    limits = CloneLimits(
        max_disk_bytes=cfg.max_clone_bytes, max_checkout_bytes=cfg.max_checkout_bytes,
        max_file_bytes=cfg.max_clone_file_bytes, memory_bytes=cfg.clone_memory_bytes,
        cpu_seconds=cfg.clone_cpu_seconds, min_free_disk_bytes=cfg.clone_min_free_disk_bytes,
    )

    async def clone(token):
        return await asyncio.to_thread(clone_repo, url, branch, dest, token,
                                       timeout=cfg.clone_timeout_seconds, limits=limits)

    if pasted_token:
        return await clone(pasted_token)
    try:
        return await clone(None)
    except CloneLimitError:
        raise
    except RuntimeError as anonymous_error:
        low = str(anonymous_error).lower()
        if "remote branch" in low or "timed out" in low:      # the repo is reachable; a token would not help
            raise
        saved = await _saved_token(repo_id)
        if not saved:
            raise
    try:
        return await clone(saved)
    except CloneLimitError:
        raise
    except RuntimeError as e:
        raise PublicError(_explain_failure_with_token(str(e))) from e


async def run_indexing(repo_id: int, access_token: str | None, *, llm, embedder) -> None:
    cfg = get_settings()
    async with SessionLocal() as s:
        repo = await s.get(Repository, repo_id)
        if repo is None:
            return
        url, branch = repo.url, repo.branch
    work = Path(cfg.work_dir) / f"job_{repo_id}_{uuid.uuid4().hex[:8]}"     # one directory per job
    timings: dict[str, float] = {}
    _t = time.perf_counter()

    def lap(name: str) -> None:
        """Record how long the stage that just finished took."""
        nonlocal _t
        now = time.perf_counter()
        timings[name] = round(now - _t, 2)
        _t = now

    try:
        await _update(repo_id, status="indexing", stage="cloning", error=None)
        url = validate_repo_url(url, cfg.allow_local_repos)                   # defence in depth (also checked by the API)
        branch = validate_branch(branch)
        sha = await _clone(repo_id, url, branch, work / "clone", access_token)
        lap("clone")
        await _update(repo_id, stage="analyzing")
        a = await asyncio.to_thread(analyze_checkout, work / "clone", max_chunks=cfg.max_chunks,
                                    max_file_bytes=cfg.max_file_bytes)
        lap("analyze")
        # Storage budget, checked BEFORE embedding so a repository that does not fit costs no Cloudflare quota.
        # This repository's own old chunks are excluded: a re-index replaces them.
        async with SessionLocal() as s:
            used_elsewhere = await total_chunks(s, exclude_repo_id=repo_id)
            if used_elsewhere + len(a.chunks) > cfg.max_total_chunks:
                raise PublicError(storage_full_message(used_elsewhere, len(a.chunks)))
            await check_storage_budget(s, sum(chunk_reservation_bytes(c.page_content) for c in a.chunks),
                                       replace_chunk_repo=repo_id)
        await _update(repo_id, stage="embedding")
        texts = [embed_text(c) for c in a.chunks]
        embedder_key = f"{cfg.embed_backend}:{cfg.embed_model}:{cfg.embed_dim}"

        # Reuse vectors from the previous index when the text and model match.
        async with SessionLocal() as s:
            rows = (
                await s.execute(
                    select(Chunk.content_hash, Chunk.embedding).where(
                        Chunk.repo_id == repo_id,
                        Chunk.content_hash.is_not(None),
                    )
                )
            ).all()

        cached = {
            content_hash: [float(value) for value in vector]
            for content_hash, vector in rows
        }
        hashes, todo_texts, todo_hashes = _plan_embeddings(
            texts, cached, embedder_key
        )

        async def report_progress(done: int, total: int) -> None:
            await _update(
                repo_id,
                index_report={
                    **a.report,
                    "embedded_chunks": len(todo_texts),
                    "reused_chunks": sum(1 for h in hashes if h in cached),
                    "embedding_progress": {"completed": done, "total": total},
                },
            )

        fresh_vectors = await _embed_all(
            todo_texts, embedder, max(1, cfg.embed_batch_size), report_progress
        )
        fresh = dict(zip(todo_hashes, fresh_vectors, strict=True))
        vectors = _assemble_vectors(hashes, cached, fresh)

        embedded_chunks = len(todo_texts)
        reused_chunks = sum(1 for h in hashes if h in cached)

        lap("embed")
        await _update(repo_id, stage="saving")
        await _save(
            repo_id,
            sha,
            a,
            vectors,
            hashes=hashes,
            embedded_chunks=embedded_chunks,
            reused_chunks=reused_chunks,
        )
        lap("save")
        module_map, summary, warnings = await _describe(repo_id, work / "clone", a, llm, embedder)
        lap("describe")
        timings["total"] = round(sum(timings.values()), 2)
        log.info("indexing repo %s timings (s): %s", repo_id, timings)
        await _update(repo_id, status="ready", stage=None, module_map=module_map, summary=summary,
                      warnings=warnings, index_report={
                          **a.report,
                          "embedded_chunks": embedded_chunks,
                          "reused_chunks": reused_chunks,
                          "timings": timings,
                      })
    except Exception as e:  # noqa: BLE001
        reference = new_reference()
        log.exception("indexing repo %s failed (reference %s)", repo_id, reference)   # full traceback: server log only
        await _update(repo_id, status="failed", stage=None, error=public_error_message(e, reference))
    finally:
        await asyncio.to_thread(safe_rmtree, work)                            # DR-03: never keep the clone

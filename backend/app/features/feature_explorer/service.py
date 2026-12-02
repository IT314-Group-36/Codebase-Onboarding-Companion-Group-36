"""Business logic and persistence for Interactive Feature Explorer."""
import json
from typing import List, Literal

from fastapi import HTTPException
from langchain_core.prompts import ChatPromptTemplate
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ai_pipeline.llm import structured_chain
from ai_pipeline.module_map import SYSTEM as BASE_SYSTEM
from app.features.feature_explorer.models import FeatureWalkthrough
from app.features.feature_explorer.trace_engine import TraceContext, trace_feature, verify_step_connection
from app.models import Repository
from app.services.qa import LLMCallError
from app.services.retrieval import hybrid_search
from app.services.storage import WALKTHROUGH_OVERHEAD_BYTES, check_storage_budget, lock_storage


class _LLMStep(BaseModel):
    title: str = Field(description="Short action-oriented title for this step")
    component_type: Literal["frontend", "api", "backend", "database", "ai_pipeline", "other"]
    what_happens: str = Field(description="Beginner-friendly explanation of what happens in this step")
    why_necessary: str = Field(description="Why this step is needed in the overall feature")
    file_path: str = Field(description="Exact file path from the provided traced units")
    symbol_name: str | None = Field(default=None, description="Function, method, or class name if present in the evidence")
    start_line: int = Field(description="Start line within the provided excerpt")
    end_line: int = Field(description="End line within the provided excerpt")
    connection_to_next: str | None = Field(
        default=None,
        description="How control or data flows to the next step, or null for the final step",
    )


class _LLMWalkthrough(BaseModel):
    title: str = Field(description="Concise title for the feature walkthrough")
    summary: str = Field(description="2-3 sentence beginner-friendly overview of how the feature works")
    steps: List[_LLMStep] = Field(max_length=16, description="Ordered steps grounded in the provided code excerpts")
    limitations: str | None = Field(
        default=None,
        description="Any gaps or missing parts if the retrieved excerpts do not cover the full end-to-end flow",
    )


class _LLMFollowUpCitation(BaseModel):
    path: str
    start_line: int
    end_line: int


class _LLMFollowUp(BaseModel):
    answer: str = Field(description="Clear, beginner-friendly answer grounded in the step and code excerpts")
    citations: List[_LLMFollowUpCitation] = Field(default_factory=list)


WALKTHROUGH_PROMPT = ChatPromptTemplate.from_messages([
    (
        "system",
        BASE_SYSTEM
        + " You are generating an Interactive Feature Explorer walkthrough for a developer onboarding onto this codebase. "
        "Arrange the relevant components into a logical execution sequence (e.g. frontend -> api -> backend -> ai_pipeline -> database where present). "
        "CRITICAL RULES: "
        "1. Use ONLY the provided file paths, symbol names, line numbers, and code excerpts. "
        "2. NEVER invent or guess file paths, function names, or line numbers. "
        "3. If the retrieved evidence is incomplete or misses a layer, state that honestly in `limitations` instead of fabricating steps. "
        "4. Keep explanations clear, concise, and beginner-friendly.",
    ),
    (
        "human",
        "Feature question: {query}\n\n"
        "Verified static relationships:\n{relationships}\n\n"
        "Ordered code excerpts (use exact file_path and line ranges):\n{excerpts}\n\n"
        "Generate a step-by-step walkthrough.",
    ),
])


FOLLOWUP_PROMPT = ChatPromptTemplate.from_messages([
    (
        "system",
        BASE_SYSTEM
        + " Answer the developer's follow-up question about a specific walkthrough step. "
        "Ground your answer ONLY in the step details and retrieved code excerpts. "
        "If the excerpts do not contain enough information, state what is missing.",
    ),
    (
        "human",
        "Feature walkthrough: {feature_query}\n"
        "Selected step ({step_title}): {file_path} lines {start_line}-{end_line}\n"
        "Step summary: {what_happens}\n\n"
        "Follow-up question: {question}\n\n"
        "Code excerpts:\n{excerpts}",
    ),
])


def _format_relationships(ctx: TraceContext) -> str:
    lines: list[str] = []
    for src, dst in ctx.call_edges[:25]:
        lines.append(f"- CALLS: {src} -> {dst}")
    for src, dst in ctx.import_edges[:25]:
        lines.append(f"- IMPORTS: {src} -> {dst}")
    return "\n".join(lines) if lines else "(No direct static call/import edges among the retrieved excerpts; sequence is inferred.)"


def _format_excerpts(ctx: TraceContext) -> str:
    blocks: list[str] = []
    for i, u in enumerate(ctx.units[:16], 1):
        sym = f" | symbol: {u.symbol_name}" if u.symbol_name else ""
        blocks.append(
            f"[{i}] file_path={u.file_path} | layer={u.component_type}{sym} | lines {u.start_line}-{u.end_line}\n"
            f"{u.content[:1800]}"
        )
    return "\n\n".join(blocks)


def _snap_to_verified_unit(ctx: TraceContext, file_path: str, symbol_name: str | None, start_line: int, end_line: int):
    """Ensure every step references a real retrieved file and valid line range."""
    units = [u for u in ctx.units[:16] if u.file_path == file_path]
    if not units:
        return None
    chosen = next((u for u in units if symbol_name and u.symbol_name == symbol_name), None)
    if chosen is None:
        chosen = next((u for u in units if u.start_line <= start_line <= u.end_line), units[0])

    s_line = max(chosen.start_line, min(start_line, chosen.end_line))
    e_line = max(s_line, min(end_line, chosen.end_line))
    if start_line < chosen.start_line or end_line > chosen.end_line or end_line < start_line:
        s_line, e_line = chosen.start_line, chosen.end_line

    return chosen, s_line, e_line


def _ground_steps(ctx: TraceContext, llm_steps: list[_LLMStep]) -> list[dict]:
    """Validate LLM-generated steps against traced units and annotate verified vs inferred edges."""
    grounded: list[dict] = []
    for raw in llm_steps:
        snapped = _snap_to_verified_unit(ctx, raw.file_path, raw.symbol_name, raw.start_line, raw.end_line)
        if snapped is None:
            continue
        unit, s_line, e_line = snapped
        grounded.append(
            {
                "step_id": f"step-{len(grounded) + 1}",
                "order": len(grounded) + 1,
                "title": raw.title.strip() or f"Inspect {unit.file_path}",
                "component_type": unit.component_type,
                "what_happens": raw.what_happens.strip(),
                "why_necessary": raw.why_necessary.strip(),
                "file_path": unit.file_path,
                "symbol_name": unit.symbol_name,
                "symbol_uid": unit.symbol_uid,
                "start_line": s_line,
                "end_line": e_line,
                "connection_to_next": raw.connection_to_next,
                "relationship_type": "inferred",
                "evidence_note": None,
                "completed": False,
            }
        )

    # Fallback if LLM returned no valid file references: build grounded steps directly from top traced units
    if not grounded:
        for u in ctx.units[:6]:
            grounded.append(
                {
                    "step_id": f"step-{len(grounded) + 1}",
                    "order": len(grounded) + 1,
                    "title": f"{u.component_type.replace('_', ' ').title()}: {u.symbol_name or u.file_path}",
                    "component_type": u.component_type,
                    "what_happens": f"Executes code in {u.file_path} (lines {u.start_line}-{u.end_line}).",
                    "why_necessary": "Identified as a relevant component by hybrid retrieval and dependency tracing.",
                    "file_path": u.file_path,
                    "symbol_name": u.symbol_name,
                    "symbol_uid": u.symbol_uid,
                    "start_line": u.start_line,
                    "end_line": u.end_line,
                    "connection_to_next": None,
                    "relationship_type": "inferred",
                    "evidence_note": None,
                    "completed": False,
                }
            )

    for idx in range(len(grounded)):
        if idx + 1 < len(grounded):
            curr = grounded[idx]
            nxt = grounded[idx + 1]
            is_verified, note = verify_step_connection(
                ctx, curr["file_path"], curr["symbol_uid"], nxt["file_path"], nxt["symbol_uid"]
            )
            curr["relationship_type"] = "verified" if is_verified else "inferred"
            curr["evidence_note"] = note or "Sequence inferred from retrieval relevance and architectural layer order."
        else:
            grounded[idx]["connection_to_next"] = None
            grounded[idx]["relationship_type"] = "none"

    return grounded


def serialize_walkthrough(row: FeatureWalkthrough) -> dict:
    steps = list(row.steps or [])
    if steps:
        steps[-1] = {**steps[-1], "relationship_type": "none", "evidence_note": None}
    if not row.commit_sha:
        for i, step in enumerate(steps[:-1]):
            if step.get("relationship_type") == "verified" and not (step.get("evidence_note") or "").startswith(
                "Verified call edge:"
            ):
                steps[i] = {**step, "relationship_type": "inferred", "evidence_note": None}
    completed = sum(1 for s in steps if s.get("completed"))
    return {
        "id": row.id,
        "repo_id": row.repo_id,
        "commit_sha": row.commit_sha,
        "feature_query": row.feature_query,
        "title": row.title,
        "summary": row.summary,
        "steps": steps,
        "source_references": row.source_references or [],
        "limitations": row.limitations,
        "completed_steps": completed,
        "total_steps": len(steps),
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def serialize_walkthrough_summary(row: FeatureWalkthrough) -> dict:
    steps = row.steps or []
    completed = sum(1 for s in steps if s.get("completed"))
    return {
        "id": row.id,
        "repo_id": row.repo_id,
        "feature_query": row.feature_query,
        "title": row.title,
        "summary": row.summary,
        "completed_steps": completed,
        "total_steps": len(steps),
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


async def generate_and_save_walkthrough(
    session: AsyncSession,
    *,
    user_id: int,
    repo: Repository,
    query: str,
    llm,
    embedder,
) -> FeatureWalkthrough:
    repo_id, commit_sha = repo.id, repo.commit_sha
    ctx = await trace_feature(session, repo_id, query, embedder)
    title, summary = query[:180], "No indexed source code matched this feature query."
    limitations = "Insufficient indexed source evidence was found for this query. Try more specific symbol, endpoint, or module keywords."
    steps = []
    if ctx.units:
        try:
            llm_out = await structured_chain(WALKTHROUGH_PROMPT, llm, _LLMWalkthrough).ainvoke(
                {
                    "query": query,
                    "relationships": _format_relationships(ctx),
                    "excerpts": _format_excerpts(ctx),
                }
            )
        except Exception as e:  # noqa: BLE001
            raise LLMCallError("Could not generate the walkthrough.") from e
        title, summary = llm_out.title[:200], llm_out.summary
        limitations = llm_out.limitations
        steps = _ground_steps(ctx, llm_out.steps)

    source_refs = [
        {
            "file_path": u.file_path,
            "symbol_uid": u.symbol_uid,
            "start_line": u.start_line,
            "end_line": u.end_line,
            "score": round(u.score, 5),
        }
        for u in ctx.units[:16]
    ]

    values = {
        "user_id": user_id,
        "repo_id": repo_id,
        "commit_sha": commit_sha,
        "feature_query": query,
        "title": title,
        "summary": summary,
        "steps": steps,
        "source_references": source_refs,
        "limitations": limitations,
    }
    await lock_storage(session)
    if not await _index_matches(session, repo_id, commit_sha, lock=True):
        raise HTTPException(409, "The indexed repository changed during generation. Please try again.")
    # Leave room for the generated ID and timestamps included in storage usage.
    reservation = len(json.dumps(values, ensure_ascii=False).encode("utf-8")) + WALKTHROUGH_OVERHEAD_BYTES + 256
    await check_storage_budget(session, reservation)
    row = FeatureWalkthrough(**values)
    session.add(row)
    await session.flush()
    await session.refresh(row)
    await session.commit()
    return row


async def _index_matches(session: AsyncSession, repo_id: int, commit_sha: str | None, *, lock: bool = False) -> bool:
    stmt = select(Repository.status, Repository.commit_sha).where(Repository.id == repo_id)
    if lock:
        stmt = stmt.with_for_update()
    return (await session.execute(stmt)).one_or_none() == ("ready", commit_sha)


async def list_walkthroughs(
    session: AsyncSession, *, user_id: int, repo_id: int, before_id: int | None, limit: int
) -> list[FeatureWalkthrough]:
    stmt = (
        select(FeatureWalkthrough)
        .where(FeatureWalkthrough.user_id == user_id, FeatureWalkthrough.repo_id == repo_id)
        .order_by(FeatureWalkthrough.id.desc())
        .limit(limit)
    )
    if before_id is not None:
        stmt = stmt.where(FeatureWalkthrough.id < before_id)
    return list((await session.execute(stmt)).scalars())


async def get_walkthrough(
    session: AsyncSession, *, walkthrough_id: int, user_id: int, repo_id: int, lock: bool = False
) -> FeatureWalkthrough | None:
    stmt = select(FeatureWalkthrough).where(
        FeatureWalkthrough.id == walkthrough_id,
        FeatureWalkthrough.user_id == user_id,
        FeatureWalkthrough.repo_id == repo_id,
    )
    if lock:
        stmt = stmt.with_for_update()
    return (await session.execute(stmt)).scalar_one_or_none()


async def update_step_completion(
    session: AsyncSession,
    *,
    walkthrough: FeatureWalkthrough,
    step_id: str,
    completed: bool,
) -> FeatureWalkthrough | None:
    steps = list(walkthrough.steps or [])
    found = False
    updated_steps = []
    for s in steps:
        if s.get("step_id") == step_id:
            found = True
            updated_steps.append({**s, "completed": completed})
        else:
            updated_steps.append(s)
    if not found:
        return None
    walkthrough.steps = updated_steps
    await session.flush()
    await session.refresh(walkthrough)
    await session.commit()
    return walkthrough


async def delete_walkthrough(session: AsyncSession, walkthrough: FeatureWalkthrough) -> None:
    await session.delete(walkthrough)
    await session.commit()


async def answer_step_followup(
    session: AsyncSession,
    *,
    walkthrough: FeatureWalkthrough,
    step_id: str,
    question: str,
    llm,
    embedder,
) -> dict | None:
    step = next((s for s in (walkthrough.steps or []) if s.get("step_id") == step_id), None)
    if step is None:
        return None
    if not walkthrough.commit_sha or not await _index_matches(session, walkthrough.repo_id, walkthrough.commit_sha):
        raise HTTPException(409, "This walkthrough is from an older or unknown index. Generate a new walkthrough.")

    retrieval_query = f"{walkthrough.feature_query} {step.get('file_path', '')} {step.get('symbol_name') or ''} {question}"
    hits = await hybrid_search(session, walkthrough.repo_id, retrieval_query, embedder, k=6, pool=24)
    excerpts = "\n\n".join(
        f"[{i}] {h['file_path']} lines {h['start_line']}-{h['end_line']}\n{h['content'][:1600]}"
        for i, h in enumerate(hits, 1)
    ) or "(No additional code excerpts found.)"

    try:
        out = await structured_chain(FOLLOWUP_PROMPT, llm, _LLMFollowUp).ainvoke(
            {
                "feature_query": walkthrough.feature_query,
                "step_title": step.get("title", step_id),
                "file_path": step.get("file_path", ""),
                "start_line": step.get("start_line", 1),
                "end_line": step.get("end_line", 1),
                "what_happens": step.get("what_happens", ""),
                "question": question,
                "excerpts": excerpts,
            }
        )
    except Exception as e:  # noqa: BLE001
        raise LLMCallError("Could not answer the follow-up.") from e

    if not await _index_matches(session, walkthrough.repo_id, walkthrough.commit_sha):
        raise HTTPException(409, "The indexed repository changed while answering. Generate a new walkthrough.")

    valid_citations = [
        c.model_dump()
        for c in out.citations
        if c.start_line <= c.end_line
        and any(
            h["file_path"] == c.path and c.start_line >= h["start_line"] and c.end_line <= h["end_line"]
            for h in hits
        )
    ]
    return {
        "step_id": step_id,
        "question": question,
        "answer": out.answer,
        "citations": valid_citations,
    }

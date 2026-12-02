"""API routes for Interactive Feature Explorer."""
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    get_embedder_dep,
    get_llm_dep,
    get_ready_user_repo,
    get_user_repo,
    limit_llm,
    limit_read,
    limit_write,
)
from app.db.session import get_session
from app.features.feature_explorer.schemas import (
    FollowUpIn,
    FollowUpOut,
    GenerateWalkthroughIn,
    StepProgressIn,
    WalkthroughOut,
    WalkthroughSummaryOut,
)
from app.features.feature_explorer.service import (
    answer_step_followup,
    delete_walkthrough,
    generate_and_save_walkthrough,
    get_walkthrough,
    list_walkthroughs,
    serialize_walkthrough,
    serialize_walkthrough_summary,
    update_step_completion,
)
from app.models import Repository, User
from app.services.qa import LLMCallError

router = APIRouter(prefix="/repos/{repo_id}/feature-explorer", tags=["feature-explorer"])


@router.post("/generate", response_model=WalkthroughOut, status_code=201)
async def generate_walkthrough(
    body: GenerateWalkthroughIn,
    repo: Repository = Depends(get_ready_user_repo),
    session: AsyncSession = Depends(get_session),
    embedder=Depends(get_embedder_dep),
    llm=Depends(get_llm_dep),
    user: User = Depends(limit_llm),
):
    if llm is None:
        raise HTTPException(503, "LLM is not configured (set LLM_API_KEY).")
    try:
        row = await generate_and_save_walkthrough(
            session,
            user_id=user.id,
            repo=repo,
            query=body.query,
            llm=llm,
            embedder=embedder,
        )
    except LLMCallError as e:
        raise HTTPException(502, f"The LLM call failed: {str(e)[:300]}") from e
    return serialize_walkthrough(row)


@router.get("", response_model=list[WalkthroughSummaryOut])
async def list_saved_walkthroughs(
    before_id: int | None = Query(default=None, gt=0),
    limit: int = Query(default=20, ge=1, le=50),
    repo: Repository = Depends(get_user_repo),
    session: AsyncSession = Depends(get_session),
    user: User = Depends(limit_read),
):
    rows = await list_walkthroughs(session, user_id=user.id, repo_id=repo.id, before_id=before_id, limit=limit)
    return [serialize_walkthrough_summary(r) for r in rows]


@router.get("/{walkthrough_id}", response_model=WalkthroughOut)
async def get_saved_walkthrough(
    walkthrough_id: int,
    repo: Repository = Depends(get_user_repo),
    session: AsyncSession = Depends(get_session),
    user: User = Depends(limit_read),
):
    row = await get_walkthrough(session, walkthrough_id=walkthrough_id, user_id=user.id, repo_id=repo.id)
    if row is None:
        raise HTTPException(404, "Walkthrough not found")
    return serialize_walkthrough(row)


@router.patch("/{walkthrough_id}/steps/{step_id}", response_model=WalkthroughOut)
async def patch_step_progress(
    walkthrough_id: int,
    step_id: str,
    body: StepProgressIn,
    repo: Repository = Depends(get_user_repo),
    session: AsyncSession = Depends(get_session),
    user: User = Depends(limit_write),
):
    row = await get_walkthrough(session, walkthrough_id=walkthrough_id, user_id=user.id, repo_id=repo.id, lock=True)
    if row is None:
        raise HTTPException(404, "Walkthrough not found")
    updated = await update_step_completion(
        session, walkthrough=row, step_id=step_id, completed=body.completed
    )
    if updated is None:
        raise HTTPException(404, "Walkthrough step not found")
    return serialize_walkthrough(updated)


@router.post("/{walkthrough_id}/follow-up", response_model=FollowUpOut)
async def ask_step_followup(
    walkthrough_id: int,
    body: FollowUpIn,
    repo: Repository = Depends(get_ready_user_repo),
    session: AsyncSession = Depends(get_session),
    embedder=Depends(get_embedder_dep),
    llm=Depends(get_llm_dep),
    user: User = Depends(limit_llm),
):
    if llm is None:
        raise HTTPException(503, "LLM is not configured (set LLM_API_KEY).")
    row = await get_walkthrough(session, walkthrough_id=walkthrough_id, user_id=user.id, repo_id=repo.id)
    if row is None:
        raise HTTPException(404, "Walkthrough not found")
    try:
        result = await answer_step_followup(
            session,
            walkthrough=row,
            step_id=body.step_id,
            question=body.question,
            llm=llm,
            embedder=embedder,
        )
    except LLMCallError as e:
        raise HTTPException(502, f"The LLM call failed: {str(e)[:300]}") from e
    if result is None:
        raise HTTPException(404, "Walkthrough step not found")
    return result


@router.delete("/{walkthrough_id}", status_code=204)
async def remove_walkthrough(
    walkthrough_id: int,
    repo: Repository = Depends(get_user_repo),
    session: AsyncSession = Depends(get_session),
    user: User = Depends(limit_write),
):
    row = await get_walkthrough(session, walkthrough_id=walkthrough_id, user_id=user.id, repo_id=repo.id)
    if row is None:
        raise HTTPException(404, "Walkthrough not found")
    await delete_walkthrough(session, row)
    return Response(status_code=204)

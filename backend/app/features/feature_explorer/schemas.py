from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints

ComponentType = Literal["frontend", "api", "backend", "database", "ai_pipeline", "other"]
RelationshipType = Literal["verified", "inferred", "none"]


class GenerateWalkthroughIn(BaseModel):
    query: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=500)]


class StepProgressIn(BaseModel):
    completed: bool


class FollowUpIn(BaseModel):
    step_id: str = Field(..., min_length=1, max_length=64)
    question: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=1000)]


class WalkthroughStepOut(BaseModel):
    step_id: str
    order: int
    title: str
    component_type: ComponentType
    what_happens: str
    why_necessary: str
    file_path: str
    symbol_name: str | None = None
    symbol_uid: str | None = None
    start_line: int
    end_line: int
    connection_to_next: str | None = None
    relationship_type: RelationshipType = "inferred"
    evidence_note: str | None = None
    completed: bool = False


class SourceRefOut(BaseModel):
    file_path: str
    symbol_uid: str | None = None
    start_line: int
    end_line: int
    score: float = 0.0


class WalkthroughOut(BaseModel):
    id: int
    repo_id: int
    commit_sha: str | None
    feature_query: str
    title: str
    summary: str
    steps: list[WalkthroughStepOut]
    source_references: list[SourceRefOut]
    limitations: str | None = None
    completed_steps: int
    total_steps: int
    created_at: datetime
    updated_at: datetime


class WalkthroughSummaryOut(BaseModel):
    id: int
    repo_id: int
    feature_query: str
    title: str
    summary: str
    completed_steps: int
    total_steps: int
    created_at: datetime
    updated_at: datetime


class FollowUpCitationOut(BaseModel):
    path: str
    start_line: int
    end_line: int


class FollowUpOut(BaseModel):
    step_id: str
    question: str
    answer: str
    citations: list[FollowUpCitationOut]

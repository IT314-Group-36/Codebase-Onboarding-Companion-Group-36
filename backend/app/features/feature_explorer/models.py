from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Index, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class FeatureWalkthrough(Base):
    """Persisted step-by-step feature walkthrough owned by one user for one repository."""

    __tablename__ = "feature_walkthroughs"
    __table_args__ = (
        Index("ix_feature_walkthroughs_user_repo_updated", "user_id", "repo_id", "updated_at"),
        Index("ix_feature_walkthroughs_user_repo_id", "user_id", "repo_id", "id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    repo_id: Mapped[int] = mapped_column(ForeignKey("repositories.id", ondelete="CASCADE"), index=True)
    commit_sha: Mapped[str | None] = mapped_column(String(40))
    feature_query: Mapped[str] = mapped_column(String(500))
    title: Mapped[str] = mapped_column(String(200))
    summary: Mapped[str] = mapped_column(Text, default="")
    steps: Mapped[list] = mapped_column(JSONB, default=list)
    source_references: Mapped[list] = mapped_column(JSONB, default=list)
    limitations: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

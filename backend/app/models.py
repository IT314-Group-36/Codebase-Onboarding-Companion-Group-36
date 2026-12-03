from datetime import datetime

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    BigInteger,
    Boolean,
    Computed,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, TSVECTOR
from sqlalchemy.orm import Mapped, mapped_column

from app.core.config import get_settings
from app.db.base import Base

EMBED_DIM = get_settings().embed_dim


class User(Base):
    """A GitHub account that signed in. The access token is stored encrypted (app.core.security)."""
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    github_id: Mapped[int] = mapped_column(BigInteger, unique=True)         # stable; the login name can change
    login: Mapped[str] = mapped_column(String(100))
    name: Mapped[str | None] = mapped_column(String(200))
    email: Mapped[str | None] = mapped_column(String(320))
    avatar_url: Mapped[str | None] = mapped_column(String(500))
    encrypted_access_token: Mapped[str | None] = mapped_column(Text)
    token_scopes: Mapped[str | None] = mapped_column(String(200))
    # Raised by logout / "log out everywhere": a session cookie is valid only while its version equals this number.
    session_version: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class Repository(Base):
    __tablename__ = "repositories"
    __table_args__ = (
        # one copy of a repo+branch per owner; two users may index the same repo separately
        UniqueConstraint("owner_id", "url", "branch", name="uq_repositories_owner_url_branch"),
        # NULL owner_id (repos registered before login existed) are not "equal" to each other in a plain
        # unique constraint, so keep the old url+branch rule for them with a partial index
        Index("uq_repositories_unowned_url_branch", "url", "branch", unique=True, postgresql_where=text("owner_id IS NULL")),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    url: Mapped[str] = mapped_column(String(500))
    branch: Mapped[str] = mapped_column(String(100), default="")           # "" = default branch
    status: Mapped[str] = mapped_column(String(20), default="queued")       # queued|indexing|ready|failed
    stage: Mapped[str | None] = mapped_column(String(30))
    error: Mapped[str | None] = mapped_column(Text)
    commit_sha: Mapped[str | None] = mapped_column(String(40))
    tech_stack: Mapped[dict | None] = mapped_column(JSONB)
    module_map: Mapped[dict | None] = mapped_column(JSONB)
    summary: Mapped[dict | None] = mapped_column(JSONB)
    index_report: Mapped[dict | None] = mapped_column(JSONB)
    warnings: Mapped[list] = mapped_column(JSONB, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class File(Base):
    __tablename__ = "files"
    __table_args__ = (UniqueConstraint("repo_id", "path", name="uq_files_repo_path"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    repo_id: Mapped[int] = mapped_column(ForeignKey("repositories.id", ondelete="CASCADE"), index=True)
    path: Mapped[str] = mapped_column(Text)
    language: Mapped[str | None] = mapped_column(String(20))
    size: Mapped[int] = mapped_column(Integer, default=0)
    sensitive: Mapped[bool] = mapped_column(Boolean, default=False)


class Symbol(Base):
    __tablename__ = "symbols"
    __table_args__ = (UniqueConstraint("repo_id", "uid", name="uq_symbols_repo_uid"),
                      Index("ix_symbols_repo_name", "repo_id", "name"))

    id: Mapped[int] = mapped_column(primary_key=True)
    repo_id: Mapped[int] = mapped_column(ForeignKey("repositories.id", ondelete="CASCADE"))
    uid: Mapped[str] = mapped_column(Text)                  # "<path>::<qualname>"
    file_path: Mapped[str] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)
    qualname: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(String(20))
    start_line: Mapped[int] = mapped_column(Integer)
    end_line: Mapped[int] = mapped_column(Integer)
    signature: Mapped[str] = mapped_column(Text, default="")


class Edge(Base):
    """kind='imports': src/dst are file paths. kind='calls': src/dst are symbol uids."""
    __tablename__ = "edges"
    __table_args__ = (Index("ix_edges_repo_kind", "repo_id", "kind"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    repo_id: Mapped[int] = mapped_column(ForeignKey("repositories.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(10))
    src: Mapped[str] = mapped_column(Text)
    dst: Mapped[str] = mapped_column(Text)


class Explanation(Base):
    """Cached LLM explanation of one file or symbol. Relationships are NOT stored (they are recomputed from the graph)."""
    __tablename__ = "explanations"
    __table_args__ = (UniqueConstraint("repo_id", "kind", "target", name="uq_explanations_repo_kind_target"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    repo_id: Mapped[int] = mapped_column(ForeignKey("repositories.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(10))           # file | symbol
    target: Mapped[str] = mapped_column(Text)               # file path or symbol uid
    commit_sha: Mapped[str | None] = mapped_column(String(40))
    payload: Mapped[dict] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Chunk(Base):
    __tablename__ = "chunks"
    __table_args__ = (Index("ix_chunks_content_tsv", "content_tsv", postgresql_using="gin"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    repo_id: Mapped[int] = mapped_column(ForeignKey("repositories.id", ondelete="CASCADE"), index=True)
    file_path: Mapped[str] = mapped_column(Text)
    symbol_uid: Mapped[str | None] = mapped_column(Text)
    start_line: Mapped[int] = mapped_column(Integer)
    end_line: Mapped[int] = mapped_column(Integer)
    content: Mapped[str] = mapped_column(Text)
    content_hash: Mapped[str | None] = mapped_column(String(64))
    embedding = mapped_column(Vector(EMBED_DIM), nullable=False)
    content_tsv = mapped_column(TSVECTOR, Computed("to_tsvector('simple', content)", persisted=True))


class Issue(Base):
    """An open GitHub issue cached for the first-week task list. Replaced wholesale on every sync."""
    __tablename__ = "issues"
    __table_args__ = (UniqueConstraint("repo_id", "number", name="uq_issues_repo_number"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    repo_id: Mapped[int] = mapped_column(ForeignKey("repositories.id", ondelete="CASCADE"), index=True)
    number: Mapped[int] = mapped_column(Integer)
    title: Mapped[str] = mapped_column(Text)
    body: Mapped[str] = mapped_column(Text, default="")            # truncated, secrets redacted
    labels: Mapped[list] = mapped_column(JSONB, default=list)
    url: Mapped[str] = mapped_column(Text, default="")
    comments: Mapped[int] = mapped_column(Integer, default=0)
    assignees: Mapped[int] = mapped_column(Integer, default=0)
    locked: Mapped[bool] = mapped_column(Boolean, default=False)
    gh_created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    gh_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class IssueSync(Base):
    """One row per repo: where the last issue sync stands. status: queued | syncing | ok | failed."""
    __tablename__ = "issue_syncs"

    repo_id: Mapped[int] = mapped_column(ForeignKey("repositories.id", ondelete="CASCADE"), primary_key=True)
    status: Mapped[str] = mapped_column(String(10), default="queued")
    message: Mapped[str | None] = mapped_column(Text)               # the error, or a note such as "no labelled issues"
    fetched: Mapped[int] = mapped_column(Integer, default=0)       # issues stored by the last successful sync
    synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))   # last SUCCESSFUL sync
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())



class TaskProgress(Base):
    """One user's progress on one first-week task of one repository. task_key is stable across re-syncs:
    'issue-<number>' for a GitHub issue, 'gen-<slug>' for an orientation task. A missing row means 'pending'."""
    __tablename__ = "task_progress"
    __table_args__ = (UniqueConstraint("user_id", "repo_id", "task_key", name="uq_task_progress_user_repo_key"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    repo_id: Mapped[int] = mapped_column(ForeignKey("repositories.id", ondelete="CASCADE"), index=True)
    task_key: Mapped[str] = mapped_column(String(80))
    status: Mapped[str] = mapped_column(String(12), default="pending")       # pending | in-progress | completed
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())



class ManagedTask(Base):
    """Persistent task inventory. Deleted entries are retained as generation tombstones."""
    __tablename__ = "managed_tasks"
    __table_args__ = (UniqueConstraint("user_id", "repo_id", "key", name="uq_managed_task_key"),
                      Index("ix_managed_task_scope", "user_id", "repo_id"))

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    repo_id: Mapped[int] = mapped_column(ForeignKey("repositories.id", ondelete="CASCADE"), nullable=False)
    key: Mapped[str] = mapped_column(String(80), nullable=False)
    source: Mapped[str] = mapped_column(String(12), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    difficulty: Mapped[str] = mapped_column(String(8), nullable=False)
    related_files: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    status: Mapped[str] = mapped_column(String(12), default="pending", nullable=False)
    deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    fingerprint: Mapped[str] = mapped_column(String(250), nullable=False)
    issue_number: Mapped[int | None] = mapped_column(Integer)
    issue_url: Mapped[str | None] = mapped_column(Text)
    # AI-generated tasks only: estimated effort (1-7 days), the persisted checklist ([{"text", "done"}]) and the
    # generation batch number that drives the easy/medium/occasional-hard rotation.
    duration_days: Mapped[int | None] = mapped_column(Integer)
    checklist: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    batch: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

class Conversation(Base):
    """A persistent Q&A conversation owned by one user for one repository."""
    __tablename__ = "conversations"
    __table_args__ = (
        Index("ix_conversations_user_repo", "user_id", "repo_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    repo_id: Mapped[int] = mapped_column(
        ForeignKey("repositories.id", ondelete="CASCADE"), index=True
    )
    title: Mapped[str] = mapped_column(String(200), default="New conversation")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now()
    )


class ConversationMessage(Base):
    """A persisted user question or assistant answer."""
    __tablename__ = "conversation_messages"
    __table_args__ = (
        Index("ix_conversation_messages_conversation_created",
              "conversation_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    conversation_id: Mapped[int] = mapped_column(
        ForeignKey("conversations.id", ondelete="CASCADE"), index=True
    )
    role: Mapped[str] = mapped_column(String(10))  # user | assistant
    content: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(
        String(12), default="completed"
    )  # pending | completed | failed
    citations: Mapped[list] = mapped_column(JSONB, default=list)
    ask_hints: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

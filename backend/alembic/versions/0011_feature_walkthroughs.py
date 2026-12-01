"""Add feature_walkthroughs table for Interactive Feature Explorer."""
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0011_feature_walkthroughs"
down_revision = "0010_task_duration_range"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "feature_walkthroughs",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("repo_id", sa.Integer(), sa.ForeignKey("repositories.id", ondelete="CASCADE"), nullable=False),
        sa.Column("feature_query", sa.String(length=500), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("summary", sa.Text(), nullable=False, server_default=""),
        sa.Column("steps", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column(
            "source_references",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("limitations", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_feature_walkthroughs_user_id", "feature_walkthroughs", ["user_id"])
    op.create_index("ix_feature_walkthroughs_repo_id", "feature_walkthroughs", ["repo_id"])
    op.create_index(
        "ix_feature_walkthroughs_user_repo_updated",
        "feature_walkthroughs",
        ["user_id", "repo_id", "updated_at"],
    )


def downgrade():
    op.drop_index("ix_feature_walkthroughs_user_repo_updated", table_name="feature_walkthroughs")
    op.drop_index("ix_feature_walkthroughs_repo_id", table_name="feature_walkthroughs")
    op.drop_index("ix_feature_walkthroughs_user_id", table_name="feature_walkthroughs")
    op.drop_table("feature_walkthroughs")

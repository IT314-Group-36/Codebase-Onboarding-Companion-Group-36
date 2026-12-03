"""Keep the target hints needed to retry a saved Q&A turn."""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0013_conversation_ask_hints"
down_revision = "0012_walkthrough_commit"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("conversation_messages", sa.Column("ask_hints", postgresql.JSONB(), nullable=True))


def downgrade():
    op.drop_column("conversation_messages", "ask_hints")

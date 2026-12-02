"""Track the indexed commit used by each walkthrough."""

import sqlalchemy as sa

from alembic import op

revision = "0012_walkthrough_commit"
down_revision = "0011_feature_walkthroughs"
branch_labels = None
depends_on = None


def upgrade():
    # The source revision of existing walkthroughs is unknown.
    op.add_column("feature_walkthroughs", sa.Column("commit_sha", sa.String(40), nullable=True))
    op.create_index("ix_feature_walkthroughs_user_repo_id", "feature_walkthroughs", ["user_id", "repo_id", "id"])


def downgrade():
    op.drop_index("ix_feature_walkthroughs_user_repo_id", table_name="feature_walkthroughs")
    op.drop_column("feature_walkthroughs", "commit_sha")

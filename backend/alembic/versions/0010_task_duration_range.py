"""Allow AI task estimates of 1 or 2 days: the duration range becomes 1-7 days (it was 3-7)."""
from alembic import op

revision = '0010_task_duration_range'
down_revision = '0009_managed_tasks'
branch_labels = None
depends_on = None


def upgrade():
    op.drop_constraint('ck_managed_task_duration', 'managed_tasks', type_='check')
    op.create_check_constraint('ck_managed_task_duration', 'managed_tasks', 'duration_days IS NULL OR duration_days BETWEEN 1 AND 7')


def downgrade():
    # Rows saved with 1 or 2 days would violate the old 3-7 rule, so raise them to the old minimum first.
    op.execute('UPDATE managed_tasks SET duration_days = 3 WHERE duration_days < 3')
    op.drop_constraint('ck_managed_task_duration', 'managed_tasks', type_='check')
    op.create_check_constraint('ck_managed_task_duration', 'managed_tasks', 'duration_days IS NULL OR duration_days BETWEEN 3 AND 7')

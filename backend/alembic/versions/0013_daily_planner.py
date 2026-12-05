"""Add day scheduling, tags and private daily journal entries.

Existing tasks are kept as unscheduled inbox items. New fields are nullable so
older task rows and older API clients remain compatible.
"""

from alembic import op
import sqlalchemy as sa


revision = "0013_daily_planner"
down_revision = "0012_meal_nullable_macros"
branch_labels = None
depends_on = None


def _inspector():
    return sa.inspect(op.get_bind())


def upgrade() -> None:
    tables = set(_inspector().get_table_names())
    if "tasks" in tables:
        columns = {column["name"] for column in _inspector().get_columns("tasks")}
        if "scheduled_date" not in columns:
            op.add_column("tasks", sa.Column("scheduled_date", sa.String(10), nullable=True))
        if "scheduled_time" not in columns:
            op.add_column("tasks", sa.Column("scheduled_time", sa.String(5), nullable=True))
        if "tags" not in columns:
            op.add_column("tasks", sa.Column("tags", sa.JSON(), nullable=True))
        indexes = {index["name"] for index in _inspector().get_indexes("tasks")}
        if "ix_tasks_scheduled_date" not in indexes:
            op.create_index("ix_tasks_scheduled_date", "tasks", ["scheduled_date"])

    if "daily_journals" not in tables:
        op.create_table(
            "daily_journals",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("day", sa.String(10), nullable=False),
            sa.Column("content", sa.Text(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_daily_journals_user_id", "daily_journals", ["user_id"])
        op.create_index("uq_daily_journals_user_day", "daily_journals", ["user_id", "day"], unique=True)


def downgrade() -> None:
    raise RuntimeError(
        "0013_daily_planner is forward-only to preserve daily notes and task metadata. "
        "Restore a verified database backup instead."
    )

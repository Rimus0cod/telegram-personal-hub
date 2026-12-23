"""Add users.pro_until and ai_usage_events table."""
from alembic import op
import sqlalchemy as sa

revision = "0024_pro_and_ai_usage"
down_revision = "0023_evening_reminders"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    user_cols = {c["name"] for c in inspector.get_columns("users")}

    if "pro_until" not in user_cols:
        op.add_column("users", sa.Column("pro_until", sa.DateTime(timezone=True), nullable=True))

    tables = set(inspector.get_table_names())
    if "ai_usage_events" not in tables:
        op.create_table(
            "ai_usage_events",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("kind", sa.String(24), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_ai_usage_events_user_created", "ai_usage_events", ["user_id", "created_at"])
        op.create_index("ix_ai_usage_events_created", "ai_usage_events", ["created_at"])


def downgrade():
    raise RuntimeError("This migration is forward-only. Restore a verified backup.")

"""Add optional evening reminder columns to users."""
from alembic import op
import sqlalchemy as sa

revision = "0023_evening_reminders"
down_revision = "0022_water_logs"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    user_cols = {c["name"] for c in inspector.get_columns("users")}

    if "evening_reminder_hour" not in user_cols:
        op.add_column("users", sa.Column("evening_reminder_hour", sa.Integer(), nullable=True))
    if "reminder_tz_offset_min" not in user_cols:
        op.add_column(
            "users",
            sa.Column(
                "reminder_tz_offset_min",
                sa.Integer(),
                nullable=False,
                server_default=sa.text("120"),
            ),
        )
    if "last_reminder_day" not in user_cols:
        op.add_column("users", sa.Column("last_reminder_day", sa.String(10), nullable=True))


def downgrade():
    raise RuntimeError("This migration is forward-only. Restore a verified backup.")

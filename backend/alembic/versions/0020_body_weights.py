"""Store one weight measurement per user and calendar day."""
from alembic import op
import sqlalchemy as sa

revision = "0020_body_weights"
down_revision = "0019_mobile_auth_sessions"
branch_labels = None
depends_on = None


def upgrade():
    # 0001 already includes current model metadata on fresh installations.
    inspector = sa.inspect(op.get_bind())
    if not inspector.has_table("body_weights"):
        op.create_table(
            "body_weights",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("day", sa.String(10), nullable=False),
            sa.Column("grams", sa.Integer(), nullable=False),
            sa.CheckConstraint("grams BETWEEN 1000 AND 1000000", name="ck_body_weights_grams"),
        )
    elif {c["name"] for c in inspector.get_columns("body_weights")} != {"id", "user_id", "day", "grams"}:
        raise RuntimeError("Unexpected body_weights schema")
    for index in inspector.get_indexes("body_weights"):
        if index["name"] == "uq_body_weights_user_day":
            if not index["unique"] or index["column_names"] != ["user_id", "day"]:
                raise RuntimeError("Unexpected body_weights user/day index")
            return
    op.create_index("uq_body_weights_user_day", "body_weights", ["user_id", "day"], unique=True)


def downgrade():
    raise RuntimeError("This migration is forward-only. Restore a verified backup.")

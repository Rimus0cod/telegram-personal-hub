"""Add per-day water logs and users.water_target_ml."""
from alembic import op
import sqlalchemy as sa

revision = "0022_water_logs"
down_revision = "0021_food_favorites"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    user_cols = {c["name"] for c in inspector.get_columns("users")}
    if "water_target_ml" not in user_cols:
        op.add_column(
            "users",
            sa.Column(
                "water_target_ml",
                sa.Integer(),
                nullable=False,
                server_default=sa.text("2200"),
            ),
        )

    if not inspector.has_table("water_logs"):
        op.create_table(
            "water_logs",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column(
                "user_id",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("day", sa.String(10), nullable=False),
            sa.Column(
                "ml",
                sa.Integer(),
                nullable=False,
                server_default=sa.text("0"),
            ),
            sa.CheckConstraint("ml BETWEEN 0 AND 20000", name="ck_water_logs_ml"),
        )
    elif {c["name"] for c in inspector.get_columns("water_logs")} != {
        "id",
        "user_id",
        "day",
        "ml",
    }:
        raise RuntimeError("Unexpected water_logs schema")

    for index in inspector.get_indexes("water_logs"):
        if index["name"] == "uq_water_logs_user_day":
            if not index["unique"] or index["column_names"] != ["user_id", "day"]:
                raise RuntimeError("Unexpected water_logs user/day index")
            return
    op.create_index(
        "uq_water_logs_user_day", "water_logs", ["user_id", "day"], unique=True
    )


def downgrade():
    raise RuntimeError("This migration is forward-only. Restore a verified backup.")

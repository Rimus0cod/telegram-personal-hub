"""Private food snapshots independent of the source meal or catalog."""
from alembic import op
import sqlalchemy as sa

revision = "0021_food_favorites"
down_revision = "0020_body_weights"
branch_labels = None
depends_on = None


def upgrade():
    inspector = sa.inspect(op.get_bind())
    if not inspector.has_table("food_favorites"):
        op.create_table(
            "food_favorites",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("food_key", sa.String(64), nullable=False),
            sa.Column("snapshot", sa.JSON(), nullable=False),
        )
    elif {col["name"] for col in inspector.get_columns("food_favorites")} != {"id", "user_id", "food_key", "snapshot"}:
        raise RuntimeError("Unexpected food_favorites schema")
    for index in inspector.get_indexes("food_favorites"):
        if index["name"] == "uq_favorite_user_key":
            if not index["unique"] or index["column_names"] != ["user_id", "food_key"]:
                raise RuntimeError("Unexpected favorite index")
            return
    op.create_index("uq_favorite_user_key", "food_favorites", ["user_id", "food_key"], unique=True)


def downgrade():
    raise RuntimeError("This migration is forward-only. Restore a verified backup.")

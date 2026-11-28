"""Personal foods: user-scoped products with owner-supplied nutrients.

A user can save a scanned barcode that has no macros, or create a product from
scratch with their own name and КБЖУ.  Rows are private to the owning account,
so manual entries never leak into the shared ``community_foods`` catalog.

Forward-only and idempotent: a fresh database may already contain the table
because ``0001_initial`` builds from the current model metadata.  No user,
catalog, community, translation or diary row is modified.
"""

from alembic import op
import sqlalchemy as sa


revision = "0010_personal_foods"
down_revision = "0009_recipe_composition"
branch_labels = None
depends_on = None

_TABLE = "personal_foods"
_INDEXES = (
    ("ix_personal_foods_user_id", ("user_id",), False),
    ("uq_personal_foods_user_barcode", ("user_id", "barcode"), True),
    ("ix_personal_foods_user_name", ("user_id", "name"), False),
    ("ix_personal_foods_normalized", ("normalized_name",), False),
)


def _inspector():
    return sa.inspect(op.get_bind())


def _tables():
    return set(_inspector().get_table_names())


def _indexes(table):
    return {index["name"] for index in _inspector().get_indexes(table)}


def upgrade() -> None:
    if _TABLE not in _tables():
        op.create_table(
            _TABLE,
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("user_id", sa.Integer(),
                      sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("barcode", sa.String(length=14), nullable=True),
            sa.Column("barcode_prefix", sa.String(length=7), nullable=True),
            sa.Column("name", sa.String(length=200), nullable=False),
            sa.Column("normalized_name", sa.String(length=200), nullable=True),
            sa.Column("brand", sa.String(length=120), nullable=False),
            sa.Column("kcal", sa.Double(), nullable=False),
            sa.Column("protein", sa.Double(), nullable=False),
            sa.Column("carbs", sa.Double(), nullable=False),
            sa.Column("fat", sa.Double(), nullable=False),
            sa.Column("serving_size", sa.Double(), nullable=False),
            sa.Column("serving_unit", sa.String(length=8), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
    existing = _indexes(_TABLE)
    for name, columns, unique in _INDEXES:
        if name not in existing:
            op.create_index(name, _TABLE, list(columns), unique=unique)


def downgrade() -> None:
    raise RuntimeError(
        "0010_personal_foods is a forward-only, data-preserving migration. "
        "Dropping personal foods would delete user-created products. Restore a "
        "verified database backup instead."
    )

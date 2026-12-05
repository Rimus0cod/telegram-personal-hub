"""Make personal-food protein, carbs and fat nullable.

A personal product may be created with only a calorie value; its protein,
carbohydrate and fat amounts are optional.  Empty fields mean "unknown" and must
be stored as NULL rather than silently coerced to zero.

``kcal`` stays required because the diary always needs a calorie value.

Forward-only and idempotent.  No existing personal-food value is changed: the
revision only relaxes the NOT NULL constraint on three columns.  PostgreSQL uses
``ALTER COLUMN ... DROP NOT NULL``; SQLite has no such statement, so the table is
rebuilt in Alembic batch mode (data and indexes are preserved).
"""

from alembic import op
import sqlalchemy as sa


revision = "0011_personal_food_nulls"
down_revision = "0010_personal_foods"
branch_labels = None
depends_on = None

_TABLE = "personal_foods"
_NULLABLE_COLUMNS = ("protein", "carbs", "fat")


def _inspector():
    return sa.inspect(op.get_bind())


def _column_nullable(table: str, column: str) -> bool | None:
    for info in _inspector().get_columns(table):
        if info["name"] == column:
            return bool(info["nullable"])
    return None


def upgrade() -> None:
    if _TABLE not in set(_inspector().get_table_names()):
        return
    pending = [column for column in _NULLABLE_COLUMNS
               if _column_nullable(_TABLE, column) is False]
    if not pending:
        return

    if op.get_bind().dialect.name == "postgresql":
        for column in pending:
            op.alter_column(
                _TABLE, column, existing_type=sa.Double(), nullable=True,
            )
        return

    # SQLite cannot drop NOT NULL in place. A batch rebuild copies every row and
    # recreates the table's indexes, so existing products are preserved.
    with op.batch_alter_table(_TABLE, recreate="always") as batch_op:
        for column in pending:
            batch_op.alter_column(column, existing_type=sa.Double(), nullable=True)


def downgrade() -> None:
    raise RuntimeError(
        "0011_personal_food_nullable_macros is a forward-only, data-preserving "
        "migration. Restoring NOT NULL would silently re-write NULL macros. "
        "Restore a verified database backup instead."
    )

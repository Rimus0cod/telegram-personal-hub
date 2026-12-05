"""Make diary macro snapshots nullable so unknown nutrients stay unknown.

A product may have an unknown protein, carbohydrate or fat amount.  The diary
must preserve that distinction: ``NULL`` means unknown, ``0`` means a known zero.
This revision relaxes ``NOT NULL`` on the macro snapshot columns of
``meal_entries`` (and their ``base_*`` counterparts used for portion scaling).
``calories`` stays required.

Existing rows are untouched: the migration only relaxes constraints, it never
recalculates or replaces a stored value.  PostgreSQL uses ``ALTER COLUMN ... DROP
NOT NULL``; SQLite is rebuilt in Alembic batch mode with all data and indexes
preserved.
"""

from alembic import op
import sqlalchemy as sa


revision = "0012_meal_nullable_macros"
down_revision = "0011_personal_food_nulls"
branch_labels = None
depends_on = None

_TABLE = "meal_entries"
_NULLABLE_COLUMNS = (
    "protein", "carbs", "fat",
    "base_protein", "base_carbs", "base_fat",
)


def _inspector():
    return sa.inspect(op.get_bind())


def _column_info(table: str, column: str):
    for info in _inspector().get_columns(table):
        if info["name"] == column:
            return info
    return None


def _needs_alter(info) -> bool:
    # Either still NOT NULL, or still carrying a server default (which would
    # replace an explicit NULL with 0 on INSERT).
    return (not info["nullable"]) or info.get("default") not in (None, "")


def upgrade() -> None:
    if _TABLE not in set(_inspector().get_table_names()):
        return
    pending = [
        column for column in _NULLABLE_COLUMNS
        if (info := _column_info(_TABLE, column)) is not None and _needs_alter(info)
    ]
    if not pending:
        return

    if op.get_bind().dialect.name == "postgresql":
        for column in pending:
            op.alter_column(
                _TABLE, column, existing_type=sa.Double(),
                nullable=True, server_default=None,
            )
        return

    with op.batch_alter_table(_TABLE, recreate="always") as batch_op:
        for column in pending:
            batch_op.alter_column(
                column, existing_type=sa.Double(),
                nullable=True, server_default=None,
            )


def downgrade() -> None:
    raise RuntimeError(
        "0012_meal_nullable_macros is a forward-only, data-preserving migration. "
        "Restoring NOT NULL would have to invent zero values for unknown macros. "
        "Restore a verified database backup instead."
    )

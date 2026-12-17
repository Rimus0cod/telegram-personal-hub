"""Mobile auth challenges and rotating user sessions.

Revision ID: 0019_mobile_auth_sessions
Revises: 0018_session_integrity
Create Date: 2026-12-17
"""

from alembic import op
import sqlalchemy as sa


revision = "0019_mobile_auth_sessions"
down_revision = "0018_session_integrity"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    if not inspector.has_table("mobile_auth_challenges"):
        op.create_table(
            "mobile_auth_challenges",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("challenge_id", sa.String(length=64), nullable=False),
            sa.Column("nonce_hash", sa.String(length=64), nullable=False),
            sa.Column("code_challenge", sa.String(length=128), nullable=False),
            sa.Column(
                "device_name",
                sa.String(length=120),
                nullable=False,
                server_default=sa.text("'Android'"),
            ),
            sa.Column(
                "status",
                sa.String(length=16),
                nullable=False,
                server_default=sa.text("'pending'"),
            ),
            sa.Column(
                "user_id",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=True,
            ),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        )
        op.create_index(
            "ix_mobile_auth_challenges_challenge_id",
            "mobile_auth_challenges",
            ["challenge_id"],
            unique=True,
        )
        op.create_index(
            "ix_mobile_auth_challenges_nonce_hash",
            "mobile_auth_challenges",
            ["nonce_hash"],
            unique=True,
        )
        op.create_index(
            "ix_mobile_auth_challenges_user_id",
            "mobile_auth_challenges",
            ["user_id"],
            unique=False,
        )

    if not inspector.has_table("user_sessions"):
        op.create_table(
            "user_sessions",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column(
                "user_id",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "device_name",
                sa.String(length=120),
                nullable=False,
                server_default=sa.text("'Android'"),
            ),
            sa.Column("access_token_hash", sa.String(length=64), nullable=False),
            sa.Column("refresh_token_hash", sa.String(length=64), nullable=False),
            sa.Column("previous_refresh_token_hash", sa.String(length=64), nullable=True),
            sa.Column("access_expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("refresh_expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_user_sessions_user_id", "user_sessions", ["user_id"], unique=False)
        op.create_index(
            "ix_user_sessions_access_token_hash",
            "user_sessions",
            ["access_token_hash"],
            unique=True,
        )
        op.create_index(
            "ix_user_sessions_refresh_token_hash",
            "user_sessions",
            ["refresh_token_hash"],
            unique=True,
        )
        op.create_index(
            "ix_user_sessions_previous_refresh_token_hash",
            "user_sessions",
            ["previous_refresh_token_hash"],
            unique=False,
        )


def downgrade() -> None:
    raise RuntimeError(
        "0019_mobile_auth_sessions is forward-only. "
        "Restore a verified backup instead of downgrading."
    )

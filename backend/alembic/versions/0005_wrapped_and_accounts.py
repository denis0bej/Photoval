"""festival_events, members.discoverable, users, and device_sessions

Revision ID: 0005_wrapped_and_accounts
Revises: 0004_favorites
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0005_wrapped_and_accounts"
down_revision: str | None = "0004_favorites"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "festival_events",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("festival_id", sa.UUID(), nullable=False),
        sa.Column("title", sa.String(length=120), nullable=False),
        sa.Column("stage", sa.String(length=80), nullable=True),
        sa.Column("start_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("end_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["festival_id"], ["festivals.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_festival_events_festival_id"), "festival_events", ["festival_id"], unique=False)

    op.add_column(
        "members",
        sa.Column("discoverable", sa.Boolean(), server_default=sa.text("true"), nullable=False),
    )

    op.create_table(
        "users",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("username", sa.String(length=40), nullable=False),
        sa.Column("username_lower", sa.String(length=40), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column("face_vault", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("username_lower"),
    )
    op.create_index(op.f("ix_users_username_lower"), "users", ["username_lower"], unique=True)

    op.add_column("members", sa.Column("user_id", sa.UUID(), nullable=True))
    op.create_index(op.f("ix_members_user_id"), "members", ["user_id"], unique=False)
    op.create_foreign_key(
        "fk_members_user_id_users", "members", "users", ["user_id"], ["id"], ondelete="SET NULL"
    )

    op.create_table(
        "device_sessions",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("member_id", sa.UUID(), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["member_id"], ["members.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("token_hash"),
    )
    op.create_index(op.f("ix_device_sessions_member_id"), "device_sessions", ["member_id"], unique=False)
    op.create_index(op.f("ix_device_sessions_token_hash"), "device_sessions", ["token_hash"], unique=True)


def downgrade() -> None:
    op.drop_index(op.f("ix_device_sessions_token_hash"), table_name="device_sessions")
    op.drop_index(op.f("ix_device_sessions_member_id"), table_name="device_sessions")
    op.drop_table("device_sessions")
    op.drop_constraint("fk_members_user_id_users", "members", type_="foreignkey")
    op.drop_index(op.f("ix_members_user_id"), table_name="members")
    op.drop_column("members", "user_id")
    op.drop_index(op.f("ix_users_username_lower"), table_name="users")
    op.drop_table("users")
    op.drop_column("members", "discoverable")
    op.drop_index(op.f("ix_festival_events_festival_id"), table_name="festival_events")
    op.drop_table("festival_events")

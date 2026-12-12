"""organizer accounts and festival ownership

Revision ID: 0006_organizers
Revises: 0005_wrapped_and_accounts
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0006_organizers"
down_revision: str | None = "0005_wrapped_and_accounts"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "organizers",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_organizers_email"), "organizers", ["email"], unique=True)
    op.create_table(
        "organizer_sessions",
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("organizer_id", sa.UUID(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["organizer_id"], ["organizers.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("token_hash"),
    )
    op.create_index(
        op.f("ix_organizer_sessions_organizer_id"), "organizer_sessions", ["organizer_id"], unique=False
    )
    op.add_column("festivals", sa.Column("organizer_id", sa.UUID(), nullable=True))
    op.create_index(op.f("ix_festivals_organizer_id"), "festivals", ["organizer_id"], unique=False)
    op.create_foreign_key(
        "festivals_organizer_id_fkey",
        "festivals",
        "organizers",
        ["organizer_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint("festivals_organizer_id_fkey", "festivals", type_="foreignkey")
    op.drop_index(op.f("ix_festivals_organizer_id"), table_name="festivals")
    op.drop_column("festivals", "organizer_id")
    op.drop_index(op.f("ix_organizer_sessions_organizer_id"), table_name="organizer_sessions")
    op.drop_table("organizer_sessions")
    op.drop_index(op.f("ix_organizers_email"), table_name="organizers")
    op.drop_table("organizers")

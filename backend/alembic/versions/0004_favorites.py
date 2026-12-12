"""favorites table: per-member saved/favorited gallery photos and clips

Revision ID: 0004_favorites
Revises: 0003_festival_assets
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0004_favorites"
down_revision: str | None = "0003_festival_assets"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "favorites",
        sa.Column("member_id", sa.UUID(), nullable=False),
        sa.Column("media_id", sa.UUID(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["media_id"], ["media.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["member_id"], ["members.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("member_id", "media_id"),
    )
    op.create_index(op.f("ix_favorites_member_id"), "favorites", ["member_id"], unique=False)


def downgrade() -> None:
    op.drop_index(op.f("ix_favorites_member_id"), table_name="favorites")
    op.drop_table("favorites")

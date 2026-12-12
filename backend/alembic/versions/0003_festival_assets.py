"""festival_assets: organizer-uploaded stickers and border frames for the videos

Revision ID: 0003_festival_assets
Revises: 0002_beat_strengths
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0003_festival_assets"
down_revision: str | None = "0002_beat_strengths"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "festival_assets",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("festival_id", sa.UUID(), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("key", sa.String(length=255), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["festival_id"], ["festivals.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_festival_assets_festival_id", "festival_assets", ["festival_id"])


def downgrade() -> None:
    op.drop_index("ix_festival_assets_festival_id", table_name="festival_assets")
    op.drop_table("festival_assets")

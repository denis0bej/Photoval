"""official photographer badge on members

Revision ID: 0007_official_photographer
Revises: 0006_organizers
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0007_official_photographer"
down_revision: str | None = "0006_organizers"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "members",
        sa.Column("is_official", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )


def downgrade() -> None:
    op.drop_column("members", "is_official")

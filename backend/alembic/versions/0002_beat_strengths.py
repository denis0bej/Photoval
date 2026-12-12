"""tracks.beat_strengths: 0..1 per beat, drives beat-aware transitions/effects (issue #21)

Revision ID: 0002_beat_strengths
Revises: 86ac97d750f8
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0002_beat_strengths"
down_revision: str | None = "86ac97d750f8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "tracks", sa.Column("beat_strengths", postgresql.JSONB(astext_type=sa.Text()), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("tracks", "beat_strengths")

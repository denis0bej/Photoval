"""DB schema. Mirrors AGENTS.md §5 — keep them in sync."""

import uuid
from datetime import datetime

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base

CLIP_DIM = 768
FACE_DIM = 512


def _uuid() -> Mapped[uuid.UUID]:
    return mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)


def _created() -> Mapped[datetime]:
    return mapped_column(DateTime(timezone=True), server_default=func.now())


class Organizer(Base):
    """A festival organizer's account (separate from attendee `User` accounts)."""

    __tablename__ = "organizers"
    id: Mapped[uuid.UUID] = _uuid()
    name: Mapped[str] = mapped_column(String(120))
    email: Mapped[str] = mapped_column(String(254), unique=True, index=True)  # stored lowercased
    password_hash: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = _created()


class OrganizerSession(Base):
    __tablename__ = "organizer_sessions"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    organizer_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("organizers.id", ondelete="CASCADE"), index=True
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Festival(Base):
    __tablename__ = "festivals"
    id: Mapped[uuid.UUID] = _uuid()
    name: Mapped[str] = mapped_column(String(120))
    code: Mapped[str] = mapped_column(String(16), unique=True, index=True)
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    timezone: Mapped[str] = mapped_column(String(64), default="Europe/Bucharest")
    cover_key: Mapped[str | None] = mapped_column(String(255))
    organizer_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("organizers.id", ondelete="SET NULL"), index=True
    )
    created_at: Mapped[datetime] = _created()


class User(Base):
    """Cross-festival & cross-device account (unique username + salted scrypt password).
    `face_vault` holds only client-side AES-GCM encrypted ciphertext — unreadable by the server."""

    __tablename__ = "users"
    id: Mapped[uuid.UUID] = _uuid()
    username: Mapped[str] = mapped_column(String(40))
    username_lower: Mapped[str] = mapped_column(String(40), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    face_vault: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()


class Member(Base):
    __tablename__ = "members"
    id: Mapped[uuid.UUID] = _uuid()
    festival_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("festivals.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    nickname: Mapped[str] = mapped_column(String(40))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    discoverable: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    is_official: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    created_at: Mapped[datetime] = _created()


class DeviceSession(Base):
    """Multi-device bearer tokens so one account can stay signed in on multiple phones/browsers."""

    __tablename__ = "device_sessions"
    id: Mapped[uuid.UUID] = _uuid()
    member_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("members.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    created_at: Mapped[datetime] = _created()


class Media(Base):
    __tablename__ = "media"
    id: Mapped[uuid.UUID] = _uuid()
    festival_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("festivals.id", ondelete="CASCADE"), index=True)
    uploader_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("members.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(8))  # photo | video
    key: Mapped[str] = mapped_column(String(255))  # original in object storage
    content_type: Mapped[str] = mapped_column(String(64), default="application/octet-stream")
    thumb_key: Mapped[str | None] = mapped_column(String(255))  # 400px webp
    large_key: Mapped[str | None] = mapped_column(String(255))  # 1080px webp (photos) / poster (videos)
    proxy_key: Mapped[str | None] = mapped_column(String(255))  # 720p mp4 (videos)
    w: Mapped[int | None] = mapped_column(Integer)
    h: Mapped[int | None] = mapped_column(Integer)
    duration: Mapped[float | None] = mapped_column(Float)
    taken_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    taken_at_source: Mapped[str | None] = mapped_column(String(8))  # exif | upload
    client_taken_at: Mapped[str | None] = mapped_column(String(32))  # naive EXIF string read client-side
    phase: Mapped[str | None] = mapped_column(String(8), index=True)  # pre | during | post
    is_private: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = mapped_column(String(12), default="pending", index=True)
    error: Mapped[str | None] = mapped_column(Text)
    scores: Mapped[dict | None] = mapped_column(JSONB)
    score: Mapped[float | None] = mapped_column(Float)
    clip_emb: Mapped[list[float] | None] = mapped_column(Vector(CLIP_DIM))
    best_segment: Mapped[dict | None] = mapped_column(JSONB)  # {"start": s, "end": s}
    created_at: Mapped[datetime] = _created()

    faces: Mapped[list["Face"]] = relationship(back_populates="media", cascade="all, delete-orphan")
    uploader: Mapped[Member] = relationship()


class Face(Base):
    __tablename__ = "faces"
    id: Mapped[uuid.UUID] = _uuid()
    media_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("media.id", ondelete="CASCADE"), index=True)
    frame_ts: Mapped[float | None] = mapped_column(Float)  # videos only
    bbox: Mapped[list[float]] = mapped_column(JSONB)  # normalized [x1, y1, x2, y2] in 0..1
    det_score: Mapped[float] = mapped_column(Float)
    emb: Mapped[list[float]] = mapped_column(Vector(FACE_DIM))
    search_blocked: Mapped[bool] = mapped_column(Boolean, default=False)
    tagged_member_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("members.id", ondelete="SET NULL"), index=True
    )

    media: Mapped[Media] = relationship(back_populates="faces")
    tagged_member: Mapped[Member | None] = relationship()

    __table_args__ = (
        Index(
            "ix_faces_emb_hnsw",
            "emb",
            postgresql_using="hnsw",
            postgresql_ops={"emb": "vector_cosine_ops"},
        ),
    )


class Appearance(Base):
    """'Photos of me' — plain links, never biometrics."""

    __tablename__ = "appearances"
    member_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("members.id", ondelete="CASCADE"), primary_key=True
    )
    media_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("media.id", ondelete="CASCADE"), primary_key=True)
    source: Mapped[str] = mapped_column(String(8))  # search | tag
    created_at: Mapped[datetime] = _created()


class Favorite(Base):
    """Saved/favorited gallery items per member (even photos uploaded by others)."""

    __tablename__ = "favorites"
    member_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("members.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    media_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("media.id", ondelete="CASCADE"), primary_key=True)
    created_at: Mapped[datetime] = _created()


class Track(Base):
    __tablename__ = "tracks"
    id: Mapped[uuid.UUID] = _uuid()
    festival_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("festivals.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(120))
    key: Mapped[str] = mapped_column(String(255))
    duration: Mapped[float | None] = mapped_column(Float)
    bpm: Mapped[float | None] = mapped_column(Float)
    beats: Mapped[list[float] | None] = mapped_column(JSONB)
    downbeats: Mapped[list[float] | None] = mapped_column(JSONB)
    beat_strengths: Mapped[list[float] | None] = mapped_column(JSONB)  # 0..1 per beat (issue #21)
    status: Mapped[str] = mapped_column(String(12), default="pending")
    created_at: Mapped[datetime] = _created()


class FestivalAsset(Base):
    """Organizer-uploaded video decorations: transparent PNG stickers, or a full-frame border (frame)."""

    __tablename__ = "festival_assets"
    id: Mapped[uuid.UUID] = _uuid()
    festival_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("festivals.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(8))  # sticker | frame
    key: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = _created()


class FestivalEvent(Base):
    """Festival schedule slot (e.g., headliner set, opening ceremony) used by Festival Wrapped."""

    __tablename__ = "festival_events"
    id: Mapped[uuid.UUID] = _uuid()
    festival_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("festivals.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(120))
    stage: Mapped[str | None] = mapped_column(String(80))
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = _created()


class Render(Base):
    __tablename__ = "renders"
    id: Mapped[uuid.UUID] = _uuid()
    festival_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("festivals.id", ondelete="CASCADE"), index=True)
    member_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("members.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(String(8))  # story | hype | recap | collage
    status: Mapped[str] = mapped_column(String(12), default="pending")
    progress: Mapped[float] = mapped_column(Float, default=0.0)
    output_key: Mapped[str | None] = mapped_column(String(255))
    params: Mapped[dict | None] = mapped_column(JSONB)
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()


__all__ = [
    "Organizer",
    "OrganizerSession",
    "Festival",
    "User",
    "Member",
    "DeviceSession",
    "Media",
    "Face",
    "Appearance",
    "Favorite",
    "Track",
    "FestivalAsset",
    "FestivalEvent",
    "Render",
]

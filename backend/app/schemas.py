"""API contracts. MIRRORED in frontend/src/api/types.ts — change both in the same PR."""

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

Phase = Literal["pre", "during", "post"]
RenderKind = Literal["story", "hype", "recap", "collage"]


class FestivalOut(BaseModel):
    id: uuid.UUID
    name: str
    code: str
    start_at: datetime
    end_at: datetime
    timezone: str
    logo_url: str | None = None


class MemberOut(BaseModel):
    id: uuid.UUID
    nickname: str


class JoinIn(BaseModel):
    nickname: str = Field(min_length=1, max_length=40)


class JoinOut(BaseModel):
    token: str
    member: MemberOut
    festival: FestivalOut


class FaceOut(BaseModel):
    id: uuid.UUID
    bbox: list[float]  # normalized [x1, y1, x2, y2]
    frame_ts: float | None = None
    tagged_member: MemberOut | None = None


class MediaOut(BaseModel):
    id: uuid.UUID
    kind: Literal["photo", "video"]
    status: str
    phase: Phase | None
    is_private: bool
    is_mine: bool
    is_favorited: bool = False
    uploader: MemberOut
    taken_at: datetime | None
    w: int | None
    h: int | None
    duration: float | None
    score: float | None
    thumb_url: str | None
    large_url: str | None
    video_url: str | None


class MediaDetail(MediaOut):
    faces: list[FaceOut]


class MediaPage(BaseModel):
    items: list[MediaOut]
    next_cursor: str | None


class UploadOut(BaseModel):
    items: list[MediaOut]
    rejected: list[str]


class MediaPatch(BaseModel):
    is_private: bool


class FaceMatch(BaseModel):
    media: MediaOut
    similarity: float
    face_id: uuid.UUID


class FaceSearchOut(BaseModel):
    faces_in_selfie: int
    matches: list[FaceMatch]
    # Returned only when return_profile=true so the client can keep the vectors
    # strictly on-device (localStorage) for one-tap refreshes; never stored server-side.
    face_vectors: list[list[float]] | None = None


class FaceVectorSearchIn(BaseModel):
    vectors: list[list[float]] = Field(min_length=1, max_length=5)
    consent: bool = False


ProbeTarget = Literal["center", "side_any", "side_pos", "side_neg"]


class FaceProbeOut(BaseModel):
    ok: bool
    status: Literal["no_face", "too_far", "off_center", "adjust", "captured"]
    message: str
    yaw: float | None = None
    side: Literal["pos", "neg"] | None = None
    # Populated only when ok=True (live pose verified); never persisted server-side.
    vector: list[float] | None = None


class HideMeOut(BaseModel):
    hidden_faces: int


class AppearancesIn(BaseModel):
    media_ids: list[uuid.UUID]


class TagIn(BaseModel):
    member_id: uuid.UUID


class RenderIn(BaseModel):
    kind: Literal["story", "hype", "collage"]
    track_id: uuid.UUID | None = None  # None = Auto (a festival track long enough for the video)
    with_me: bool = False  # only photos I'm in ("Photos of me")
    by_me: bool = False  # only photos I uploaded
    # the user's own ordered selection from the preview (None = let the AI pick)
    media_ids: list[uuid.UUID] | None = Field(default=None, max_length=60)


class PlanItem(BaseModel):
    media: "MediaOut"
    chapter: Phase | None  # story: which chapter the photo plays in


class PlanOut(BaseModel):
    """Preview of a video before rendering: exactly the media that will be used, in order."""

    kind: RenderKind
    items: list[PlanItem]
    track: "TrackOut | None"
    seconds: float | None  # video length with this selection and track
    available: int  # media matching the filters (what the AI picked from)


class RenderOut(BaseModel):
    id: uuid.UUID
    kind: RenderKind
    status: str
    progress: float
    url: str | None
    error: str | None
    created_at: datetime
    track_title: str | None = None
    with_me: bool = False
    by_me: bool = False


# ---- admin ----


class FestivalCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    code: str | None = Field(default=None, max_length=16)
    start_at: datetime
    end_at: datetime
    timezone: str = "Europe/Bucharest"


class TrackOut(BaseModel):
    id: uuid.UUID
    title: str
    status: str
    bpm: float | None
    duration: float | None
    preview_start: float | None = None  # where a 10 s preview should start (the energetic part)


class FestivalAssetOut(BaseModel):
    id: uuid.UUID
    kind: Literal["sticker", "frame"]
    url: str


class RenderCandidatesOut(BaseModel):
    """How many ready photos/clips each filter combination would give the AI to pick from."""

    count: int
    photos_of_me: int
    my_uploads: int


class StatsOut(BaseModel):
    members: int
    media: int
    media_ready: int
    faces: int
    by_phase: dict[str, int]
    tracks: list[TrackOut]
    recaps: list[RenderOut]

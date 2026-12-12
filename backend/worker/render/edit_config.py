"""Declarative edit configuration contract (Python -> Remotion).

Converts the AI-selected Timeline + Festival Theme into a deterministic, frame-accurate
`edit_config.json` consumed by `renderer/render.mjs`.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, Field

from app.config import get_settings
from worker.render import decor
from worker.render.timeline import Timeline

TransitionType = Literal["zoom_blur", "whip", "film_burn", "flash", "glitch", "crossfade"]
BeatFxType = Literal["zoom_pulse", "shake", "rgb_split", "exposure", "lens_warp", "vignette"]
MotionKind = Literal["hold", "push_in", "pull_out", "drift", "match_face"]
TitleStyle = Literal["slab", "ticket", "neon", "polaroid", "burst"]
TemplateName = Literal["tiktok_festival_dump", "cinema_recap", "bw_club_strobe", "kinetic_hype"]


class CanvasConfig(BaseModel):
    width: int = 1080
    height: int = 1920
    fps: int = 30


class FestivalThemeConfig(BaseModel):
    name: str
    subtitle: str = ""
    hashtag: str = ""
    creator: str = ""
    palette: list[str] = Field(default_factory=lambda: ["#a040ff", "#ed3a7c", "#3cbeff"])
    logoFile: str | None = None


class AudioConfig(BaseModel):
    file: str = ""
    startSec: float = 0.0
    durationSec: float = 0.0
    fadeInSec: float = 0.25
    fadeOutSec: float = 1.5
    bpm: float = 120.0
    beats: list[float] = Field(default_factory=list)
    beatStrengths: list[float] = Field(default_factory=list)
    dropFrame: int | None = None


class FocusPoint(BaseModel):
    x: float = 0.5
    y: float = 0.5


class MotionConfig(BaseModel):
    kind: MotionKind = "drift"
    amount: float = 0.04


class TakenAtLabel(BaseModel):
    day: str
    clock: str = ""


class TitleConfig(BaseModel):
    style: TitleStyle = "slab"
    text: str
    sub: str = ""
    beatFrames: list[int] = Field(default_factory=list)
    bgFile: str | None = None
    bgWidth: int | None = None
    bgHeight: int | None = None
    bgLayout: Literal["cover", "contain_blur"] = "cover"
    bgFocus: FocusPoint = Field(default_factory=FocusPoint)


class TransitionConfig(BaseModel):
    type: TransitionType = "crossfade"
    durationFrames: int = 8
    strength: float = 0.7
    direction: int = 1
    isDrop: bool = False


class BeatFxConfig(BaseModel):
    offsetFrame: int
    type: BeatFxType
    strength: float = 0.5


class LyricCueConfig(BaseModel):
    startFrame: int
    endFrame: int
    text: str
    emphasis: Literal["normal", "stutter", "hero"] = "normal"
    color: str = ""


class SegmentConfig(BaseModel):
    id: str
    kind: Literal["title", "photo", "video"]
    startFrame: int
    endFrame: int
    file: str | None = None
    width: int | None = None
    height: int | None = None
    layout: Literal["cover", "contain_blur"] = "cover"
    focus: FocusPoint = Field(default_factory=FocusPoint)
    faceScale: float | None = None
    motion: MotionConfig = Field(default_factory=MotionConfig)
    videoStartSec: float = 0.0
    takenAt: TakenAtLabel | None = None
    title: TitleConfig | None = None
    transitionIn: TransitionConfig | None = None
    punchIn: bool = False
    beatFx: list[BeatFxConfig] = Field(default_factory=list)
    kineticWord: str | None = None
    stutterPulse: bool = False


class EditConfig(BaseModel):
    version: int = 1
    template: TemplateName = "tiktok_festival_dump"
    kind: Literal["story", "hype", "recap"] = "hype"
    seed: str = ""
    canvas: CanvasConfig = Field(default_factory=CanvasConfig)
    festival: FestivalThemeConfig
    audio: AudioConfig
    sweeps: list[int] = Field(default_factory=list)
    lyricCues: list[LyricCueConfig] = Field(default_factory=list)
    segments: list[SegmentConfig] = Field(default_factory=list)


@dataclass
class MediaAssetMeta:
    file: str
    width: int
    height: int
    face_boxes: list[list[float]]
    taken_at: object = None
    best_segment: dict | None = None


_TRANSITION_MAP: dict[str, tuple[TransitionType, int]] = {
    "zoom_through": ("zoom_blur", 10),
    "whip": ("whip", 8),
    "flash": ("flash", 6),
    "glitch": ("glitch", 6),
    "crossfade": ("crossfade", 10),
}

_FX_MAP: dict[str, BeatFxType] = {
    "zoom_pulse": "zoom_pulse",
    "shake": "shake",
    "rgb_split": "rgb_split",
    "exposure": "exposure",
    "vignette": "vignette",
}


def _bgr_to_hex(bgr: tuple[int, int, int]) -> str:
    b, g, r = (max(0, min(255, int(v))) for v in bgr)
    return f"#{r:02x}{g:02x}{b:02x}"


def _face_focus_and_scale(face_boxes: list[list[float]]) -> tuple[FocusPoint, float | None]:
    if not face_boxes:
        return FocusPoint(x=0.5, y=0.5), None
    wts = [max(1e-6, (b[2] - b[0]) * (b[3] - b[1])) for b in face_boxes]
    total = sum(wts)
    cx = sum(((b[0] + b[2]) / 2.0) * w for b, w in zip(face_boxes, wts, strict=True)) / total
    cy = sum(((b[1] + b[3]) / 2.0) * w for b, w in zip(face_boxes, wts, strict=True)) / total
    max_h = max(max(0.01, b[3] - b[1]) for b in face_boxes)
    return (
        FocusPoint(x=round(min(0.95, max(0.05, cx)), 4), y=round(min(0.95, max(0.05, cy)), 4)),
        round(max_h, 4),
    )


def _choose_layout(
    width: int, height: int, face_boxes: list[list[float]], target_aspect: float = 9.0 / 16.0
) -> Literal["cover", "contain_blur"]:
    if width <= 0 or height <= 0:
        return "cover"
    aspect = width / height
    if face_boxes:
        if aspect <= target_aspect * 1.15:
            return "cover"
        # Cover crop width fraction of source image when fitted vertically to 9:16
        cover_w_frac = target_aspect / aspect
        min_x = min(b[0] for b in face_boxes)
        max_x = max(b[2] for b in face_boxes)
        return "cover" if (max_x - min_x) <= cover_w_frac * 0.90 else "contain_blur"
    return "cover" if aspect <= 1.45 else "contain_blur"


def _map_transition(name: str | None, strength: float, is_drop: bool, idx: int) -> TransitionConfig | None:
    if not name or name not in _TRANSITION_MAP:
        return None
    ttype, dur = _TRANSITION_MAP[name]
    if is_drop:
        ttype, dur = "zoom_blur", 12
    elif ttype == "crossfade" and strength >= 0.72:
        ttype, dur = "film_burn", 10
    return TransitionConfig(
        type=ttype,
        durationFrames=dur,
        strength=round(float(strength), 3),
        direction=1 if idx % 2 == 0 else -1,
        isDrop=is_drop,
    )


def build_edit_config(
    tl: Timeline,
    theme: decor.Theme,
    media_meta: dict[uuid.UUID, MediaAssetMeta],
    audio_file: str,
    seed: str,
    kind: Literal["story", "hype", "recap"] = "hype",
    subtitle: str = "",
    bpm: float = 120.0,
    beats: list[float] | None = None,
    beat_strengths: list[float] | None = None,
    logo_file: str | None = None,
    template: TemplateName = "tiktok_festival_dump",
    creator: str = "",
    force_cover: bool = False,
    fps: int = 30,
) -> EditConfig:
    """Convert an AI Timeline + Theme into a deterministic, contiguous-frame EditConfig."""
    base_motion = max(0.038, float(get_settings().photo_motion))
    segments: list[SegmentConfig] = []
    cursor_frame = 0
    drop_frame: int | None = None

    rel_beats = [round(b - tl.audio_start, 4) for b in (beats or []) if b >= tl.audio_start - 1e-3]
    rel_strengths = [
        float(s)
        for b, s in zip(beats or [], beat_strengths or [0.6] * len(beats or []), strict=False)
        if b >= tl.audio_start - 1e-3
    ]

    for idx, seg in enumerate(tl.segments):
        start_f = cursor_frame
        end_f = max(start_f + 1, round(seg.t1 * fps))
        dur_f = end_f - start_f
        cursor_frame = end_f

        if seg.is_drop and drop_frame is None:
            drop_frame = start_f

        trans = _map_transition(seg.transition_in, seg.transition_strength, seg.is_drop, idx)

        if seg.kind == "title":
            bg_meta = media_meta.get(seg.bg_item.id) if seg.bg_item else None
            bg_focus, _ = _face_focus_and_scale(bg_meta.face_boxes if bg_meta else [])
            bg_layout = (
                _choose_layout(bg_meta.width, bg_meta.height, bg_meta.face_boxes) if bg_meta else "cover"
            )
            t_style: TitleStyle = (
                seg.style if seg.style in ("slab", "ticket", "neon", "polaroid", "burst") else "slab"
            )
            segments.append(
                SegmentConfig(
                    id=f"seg_{idx}",
                    kind="title",
                    startFrame=start_f,
                    endFrame=end_f,
                    transitionIn=trans,
                    punchIn=seg.punch,
                    title=TitleConfig(
                        style=t_style,
                        text=seg.text,
                        sub=seg.sub,
                        beatFrames=[round(bt * fps) for bt in seg.beat_times],
                        bgFile=bg_meta.file if bg_meta else None,
                        bgWidth=bg_meta.width if bg_meta else None,
                        bgHeight=bg_meta.height if bg_meta else None,
                        bgLayout=bg_layout,
                        bgFocus=bg_focus,
                    ),
                )
            )
            continue

        meta = media_meta.get(seg.item.id) if seg.item else None
        if meta is None:
            continue

        focus, face_scale = _face_focus_and_scale(meta.face_boxes)
        layout: Literal["cover", "contain_blur"] = (
            "cover" if force_cover else _choose_layout(meta.width, meta.height, meta.face_boxes)
        )
        day_lbl, clock_lbl = theme.day_label(seg.item.taken_at if seg.item else None)

        # Face-locked match-cut on rapid post-drop beats when faces are present; kinetic drift/push otherwise
        if seg.kind == "photo" and dur_f <= 20 and meta.face_boxes:
            motion = MotionConfig(kind="match_face", amount=0.06)
        elif seg.kind == "photo":
            modes: tuple[MotionKind, ...] = ("push_in", "pull_out", "drift")
            motion = MotionConfig(kind=modes[idx % len(modes)], amount=base_motion)
        else:
            motion = MotionConfig(kind="hold", amount=0.0)

        beat_fx: list[BeatFxConfig] = []
        for bt, fx_kind, fx_strength in seg.effects:
            mapped = _FX_MAP.get(fx_kind)
            if mapped:
                if mapped == "zoom_pulse" and fx_strength >= 0.72:
                    mapped = "lens_warp"
                beat_fx.append(
                    BeatFxConfig(
                        offsetFrame=max(0, min(dur_f - 1, round(bt * fps))),
                        type=mapped,
                        strength=round(float(fx_strength), 3),
                    )
                )

        video_start = float((meta.best_segment or {}).get("start", 0.0)) if seg.kind == "video" else 0.0

        segments.append(
            SegmentConfig(
                id=f"seg_{idx}",
                kind="video" if seg.kind == "video" else "photo",
                startFrame=start_f,
                endFrame=end_f,
                file=meta.file,
                width=meta.width,
                height=meta.height,
                layout=layout,
                focus=focus,
                faceScale=face_scale,
                motion=motion,
                videoStartSec=video_start,
                takenAt=TakenAtLabel(day=day_lbl, clock=clock_lbl),
                transitionIn=trans,
                punchIn=seg.punch,
                beatFx=beat_fx,
            )
        )

    total_duration = round(cursor_frame / fps, 4)
    sweeps = [round(s * fps) for s in tl.sweeps if 0 <= round(s * fps) < cursor_frame]

    return EditConfig(
        version=1,
        template=template,
        kind=kind,
        seed=seed,
        canvas=CanvasConfig(width=1080, height=1920, fps=fps),
        festival=FestivalThemeConfig(
            name=theme.name,
            subtitle=subtitle,
            hashtag=theme.hashtag,
            creator=creator,
            palette=[_bgr_to_hex(c) for c in theme.palette],
            logoFile=logo_file,
        ),
        audio=AudioConfig(
            file=audio_file,
            startSec=round(tl.audio_start, 4),
            durationSec=total_duration,
            fadeInSec=0.25,
            fadeOutSec=1.5,
            bpm=round(float(bpm or 120.0), 2),
            beats=rel_beats,
            beatStrengths=rel_strengths,
            dropFrame=drop_frame,
        ),
        sweeps=sweeps,
        segments=segments,
    )

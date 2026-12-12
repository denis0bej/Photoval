"""Festival Wrapped: Festival Duo (via appearances + visual face clustering) & event recap."""

import uuid
from collections import Counter, defaultdict
from datetime import datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import numpy as np
from fastapi import APIRouter, Depends
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from app import schemas
from app.access import favorited_ids, media_out, member_out, visible_media
from app.auth import current_member
from app.config import get_settings
from app.db import get_db
from app.models import Appearance, Favorite, Festival, FestivalEvent, Media, Member
from app.routers.festivals import festival_out

router = APIRouter(tags=["wrapped"])


def _safe_tz(tz_name: str) -> ZoneInfo:
    try:
        return ZoneInfo(tz_name)
    except ZoneInfoNotFoundError:
        return ZoneInfo("UTC")


def _media_ts(m: Media) -> datetime:
    return m.taken_at or m.created_at


def _format_names(names: list[str]) -> str:
    if not names:
        return ""
    if len(names) == 1:
        return names[0]
    if len(names) == 2:
        return f"{names[0]} & {names[1]}"
    return f"{names[0]}, {names[1]} +{len(names) - 2}"


def summarize_event_activity(
    items: list[Media],
    with_friends: list[str],
    friend_counts: list[tuple[str, int]] | None = None,
) -> tuple[str, str]:
    """Build a short vibe badge and truthful activity line from media metadata & AI scores."""
    if not items:
        return ("Phone in pocket", "Enjoyed the set offline.")

    total = len(items)
    photos = sum(1 for m in items if m.kind == "photo")
    videos = sum(1 for m in items if m.kind == "video")
    scores = [m.scores or {} for m in items]
    avg_vibe = sum(float(s.get("vibe", 0.0)) for s in scores) / total
    avg_people = sum(float(s.get("people", 0.0)) for s in scores) / total
    avg_aesthetic = sum(float(s.get("aesthetic", 0.0)) for s in scores) / total
    max_faces = max((len(m.faces) for m in items), default=0)

    parts: list[str] = []
    if photos:
        parts.append(f"{photos} {'photo' if photos == 1 else 'photos'}")
    if videos:
        parts.append(f"{videos} {'clip' if videos == 1 else 'clips'}")
    count_phrase = " & ".join(parts)

    # Be exact about how many photos actually include each friend!
    counts = friend_counts if friend_counts is not None else [(n, total) for n in with_friends]
    top_friend_count = counts[0][1] if counts else 0
    if not counts:
        friends_phrase = ""
    elif len(counts) == 1:
        fname, fcnt = counts[0]
        friends_phrase = f" with {fname}" if fcnt >= total else f" ({fcnt} with {fname})"
    else:
        all_together = all(fcnt >= total for _, fcnt in counts[:2])
        names_str = _format_names([n for n, _ in counts])
        friends_phrase = (
            f" with {names_str}" if all_together else f" ({top_friend_count} with {counts[0][0]})"
        )

    mostly_with_friend = bool(counts) and top_friend_count >= max(2, (total + 1) // 2)

    if videos >= photos and videos > 0:
        tag = "Filming the drop"
        detail = f"{count_phrase.capitalize()}{friends_phrase}."
    elif avg_vibe >= 0.58:
        tag = "Front-row energy"
        detail = f"{count_phrase.capitalize()}{friends_phrase} in the stage lights."
    elif max_faces >= 3 or len(with_friends) >= 2:
        tag = "Crew energy"
        detail = f"{count_phrase.capitalize()}{friends_phrase}."
    elif mostly_with_friend:
        tag = "Duo vibes"
        detail = f"{count_phrase.capitalize()}{friends_phrase}."
    elif avg_people >= 0.55:
        tag = "Camera ready"
        detail = f"{count_phrase.capitalize()}{friends_phrase}."
    elif avg_aesthetic >= 0.52:
        tag = "Golden shots"
        detail = f"{count_phrase.capitalize()}{friends_phrase}."
    else:
        tag = "Catching the vibe"
        detail = f"{count_phrase.capitalize()}{friends_phrase}."

    return tag, detail


def compute_persona(
    stats: schemas.WrappedStats,
    top_friends: list[schemas.WrappedCoStar],
    peak_hour_int: int | None,
) -> tuple[str, str]:
    """Pick a fun festival persona badge based on the user's actual behavior."""
    if stats.total_memories == 0:
        return ("Mystery Guest", "Upload photos or run Find me to unlock your wrap.")
    if top_friends and top_friends[0].shared_count >= 3:
        who = top_friends[0].member.nickname if top_friends[0].member else "your duo"
        return ("Dynamic Duo", f"Inseparable with {who} all weekend.")
    if stats.photos_of_me >= max(4, stats.uploads + 2):
        return ("Main Character", "Every lens in the crowd found you.")
    if stats.uploads >= 8 and stats.uploads >= stats.photos_of_me * 1.5:
        return ("The Paparazzi", "Half the memories came from your camera.")
    if peak_hour_int is not None and (peak_hour_int >= 22 or peak_hour_int <= 4):
        return ("Night Owl", f"Peak energy at {stats.peak_hour}.")
    if stats.favorites >= 4:
        return ("Vibe Curator", "Sharp eye for the best moments.")
    if stats.videos >= 3:
        return ("Aftermovie Director", "Always recording right before the drop.")
    return ("Festival Explorer", "Collecting memories all weekend.")


def build_auto_chapters(
    items: list[Media], tz: ZoneInfo
) -> list[tuple[str, str, str | None, datetime, datetime, list[Media]]]:
    """Synthesize time-of-day / phase chapters when the organizer hasn't configured schedule events."""
    buckets: dict[str, list[Media]] = defaultdict(list)
    meta: dict[str, tuple[str, str | None]] = {
        "pre": ("Before the Gates", "Pre-festival"),
        "morning": ("Morning & Warm-Up", "Daytime"),
        "afternoon": ("Afternoon Grooves", "Daytime"),
        "golden": ("Golden Hour", "Sunset"),
        "peak": ("Peak Night & Headliners", "Mainstage hours"),
        "late": ("After-Hours Crew", "Late night"),
        "post": ("Aftermath & Recovery", "Post-festival"),
    }

    for m in items:
        ts = _media_ts(m)
        local_ts = ts.astimezone(tz)
        if m.phase == "pre":
            key = "pre"
        elif m.phase == "post":
            key = "post"
        else:
            h = local_ts.hour
            if 6 <= h < 14:
                key = "morning"
            elif 14 <= h < 18:
                key = "afternoon"
            elif 18 <= h < 21:
                key = "golden"
            elif h >= 21 or h < 1:
                key = "peak"
            else:
                key = "late"
        buckets[key].append(m)

    order = ["pre", "morning", "afternoon", "golden", "peak", "late", "post"]
    out: list[tuple[str, str, str | None, datetime, datetime, list[Media]]] = []
    for key in order:
        group = buckets.get(key)
        if not group:
            continue
        group_sorted = sorted(group, key=_media_ts)
        title, stage = meta[key]
        out.append(
            (
                f"auto-{key}",
                title,
                stage,
                _media_ts(group_sorted[0]),
                _media_ts(group_sorted[-1]),
                group_sorted,
            )
        )
    return out


def rank_co_stars(
    media_by_id: dict[uuid.UUID, Media],
    target_media_ids: set[uuid.UUID],
    people_by_media: dict[uuid.UUID, set[uuid.UUID]],
    members_by_id: dict[uuid.UUID, Member],
    my_id: uuid.UUID,
    limit: int = 3,
) -> list[schemas.WrappedCoStar]:
    """Rank other festival members by how many photos they share with the current member."""
    shared: dict[uuid.UUID, list[Media]] = defaultdict(list)
    for mid in target_media_ids:
        m = media_by_id.get(mid)
        if not m:
            continue
        for other_id in people_by_media.get(mid, set()):
            if other_id != my_id and other_id in members_by_id:
                shared[other_id].append(m)

    ranked = sorted(
        shared.items(),
        key=lambda kv: (len(kv[1]), max((m.score or 0.0) for m in kv[1])),
        reverse=True,
    )[:limit]

    result: list[schemas.WrappedCoStar] = []
    for other_id, photos in ranked:
        photos_sorted = sorted(photos, key=lambda m: (m.score or 0.0), reverse=True)
        top_photos = [m for m in photos_sorted if m.thumb_key][:4]
        result.append(
            schemas.WrappedCoStar(
                member=member_out(members_by_id[other_id]),
                shared_count=len(photos),
                sample_thumbs=[f"/api/media/{m.id}/thumb" for m in top_photos],
                sample_media_ids=[m.id for m in top_photos],
            )
        )
    return result


def detect_visual_duo(
    photos: list[Media],
    threshold: float = 0.44,
) -> schemas.WrappedCoStar | None:
    """Find your Festival Duo purely from gallery face embeddings (no tagging required!).
    Clusters non-blocked faces across your photos: the most frequent face is you; the second
    person who appears alongside you most often becomes your Festival Duo."""
    clusters: list[tuple[np.ndarray, int, set[uuid.UUID]]] = []
    media_by_id = {m.id: m for m in photos}

    for m in photos:
        used_clusters: set[int] = set()
        for f in getattr(m, "faces", []) or []:
            if getattr(f, "search_blocked", False):
                continue
            raw_emb = getattr(f, "emb", None)
            if raw_emb is None:
                continue
            vec = np.asarray(raw_emb, dtype=np.float32)
            norm = float(np.linalg.norm(vec))
            if norm < 1e-6:
                continue
            vec = vec / norm

            best_i = -1
            best_sim = threshold
            for ci, (centroid, _cnt, mids) in enumerate(clusters):
                if ci in used_clusters or m.id in mids:
                    continue
                sim = float(centroid @ vec)
                if sim >= best_sim:
                    best_sim = sim
                    best_i = ci

            if best_i >= 0:
                centroid, cnt, mids = clusters[best_i]
                new_centroid = centroid * cnt + vec
                n_norm = float(np.linalg.norm(new_centroid))
                if n_norm > 1e-6:
                    new_centroid = new_centroid / n_norm
                mids.add(m.id)
                clusters[best_i] = (new_centroid, cnt + 1, mids)
                used_clusters.add(best_i)
            else:
                clusters.append((vec, 1, {m.id}))
                used_clusters.add(len(clusters) - 1)

    if len(clusters) < 2:
        return None

    clusters.sort(key=lambda c: len(c[2]), reverse=True)
    primary_mids = clusters[0][2]

    best_shared: set[uuid.UUID] = set()
    for _, _, other_mids in clusters[1:]:
        overlap = primary_mids & other_mids
        if len(overlap) > len(best_shared):
            best_shared = overlap

    if not best_shared:
        return None

    shared_photos = sorted(
        (media_by_id[mid] for mid in best_shared if mid in media_by_id),
        key=lambda m: (m.score or 0.0),
        reverse=True,
    )
    top_photos = [m for m in shared_photos if m.thumb_key][:4]
    return schemas.WrappedCoStar(
        member=None,
        shared_count=len(shared_photos),
        sample_thumbs=[f"/api/media/{m.id}/thumb" for m in top_photos],
        sample_media_ids=[m.id for m in top_photos],
    )


@router.get("/me/wrapped", response_model=schemas.WrappedOut)
def my_wrapped(me: Member = Depends(current_member), db: Session = Depends(get_db)):
    festival = db.get(Festival, me.festival_id)
    assert festival is not None
    tz = _safe_tz(festival.timezone)

    # Media where the user appears (via Find me / "I'm in this").
    me_in_ids = set(db.scalars(select(Appearance.media_id).where(Appearance.member_id == me.id)))

    # All ready, visible media that belong to the user's personal festival journey.
    personal_cond = Media.uploader_id == me.id
    if me_in_ids:
        personal_cond = or_(personal_cond, Media.id.in_(me_in_ids))

    my_media = list(
        db.scalars(
            select(Media)
            .where(visible_media(me), Media.status == "ready", personal_cond)
            .options(selectinload(Media.uploader), selectinload(Media.faces))
            .order_by(Media.taken_at.asc().nullslast(), Media.created_at.asc())
        )
    )
    media_by_id = {m.id: m for m in my_media}
    my_media_ids = list(media_by_id.keys())
    visible_me_in_ids = me_in_ids & set(my_media_ids)

    fav_ids = favorited_ids(db, me, my_media_ids)
    total_favorites = (
        db.scalar(
            select(func.count(Favorite.media_id))
            .join(Media, Media.id == Favorite.media_id)
            .where(Favorite.member_id == me.id, visible_media(me))
        )
        or 0
    )

    # Map every personal media item -> other members who also saved it via Find me / appearances.
    people_by_media: dict[uuid.UUID, set[uuid.UUID]] = defaultdict(set)
    other_member_ids: set[uuid.UUID] = set()
    if my_media_ids:
        for mid, member_id in db.execute(
            select(Appearance.media_id, Appearance.member_id).where(Appearance.media_id.in_(my_media_ids))
        ):
            people_by_media[mid].add(member_id)
            if member_id != me.id:
                other_member_ids.add(member_id)

    members_by_id: dict[uuid.UUID, Member] = {}
    if other_member_ids:
        for mem in db.scalars(
            select(Member).where(Member.id.in_(other_member_ids), Member.festival_id == me.festival_id)
        ):
            members_by_id[mem.id] = mem

    # 1. Try named co-appearances (friends who also used Find me).
    top_friends = rank_co_stars(media_by_id, visible_me_in_ids, people_by_media, members_by_id, me.id)
    if not top_friends and my_media_ids:
        top_friends = rank_co_stars(media_by_id, set(my_media_ids), people_by_media, members_by_id, me.id)

    # 2. If nobody else ran Find me, detect "Your Festival Duo!" visually via face embeddings.
    if not top_friends:
        duo_pool = [media_by_id[mid] for mid in visible_me_in_ids] if visible_me_in_ids else my_media
        visual_duo = detect_visual_duo(duo_pool, threshold=get_settings().face_match_threshold + 0.04)
        if visual_duo:
            top_friends = [visual_duo]

    # Biggest group shot
    group_pool = [media_by_id[mid] for mid in visible_me_in_ids] if visible_me_in_ids else my_media
    biggest_group = max(group_pool, key=lambda m: (len(m.faces), m.score or 0.0), default=None)
    biggest_group_faces = len(biggest_group.faces) if biggest_group else 0
    if biggest_group_faces < 2:
        biggest_group = None
        biggest_group_faces = 0

    best_shot = max(my_media, key=lambda m: (m.score or 0.0), default=None)

    # Peak hour in the festival timezone.
    hour_counts: Counter[int] = Counter(_media_ts(m).astimezone(tz).hour for m in my_media)
    peak_hour_int = hour_counts.most_common(1)[0][0] if hour_counts else None
    peak_hour_str = f"{peak_hour_int:02d}:00" if peak_hour_int is not None else None

    # Festival schedule events -> "what were you doing during each event?"
    custom_events = list(
        db.scalars(
            select(FestivalEvent)
            .where(FestivalEvent.festival_id == festival.id)
            .order_by(FestivalEvent.start_at.asc(), FestivalEvent.created_at.asc())
        )
    )
    has_custom_schedule = len(custom_events) > 0

    def _event_friends(items: list[Media]) -> list[tuple[str, int]]:
        counts: Counter[uuid.UUID] = Counter()
        for m in items:
            for uid in people_by_media.get(m.id, set()):
                if uid != me.id and uid in members_by_id:
                    counts[uid] += 1
        return [(members_by_id[uid].nickname, cnt) for uid, cnt in counts.most_common(3)]

    event_activities: list[schemas.WrappedEventActivity] = []
    if has_custom_schedule:
        for ev in custom_events:
            matched = [m for m in my_media if ev.start_at <= _media_ts(m) <= ev.end_at]
            friend_counts = _event_friends(matched)
            friends = [n for n, _ in friend_counts]
            vibe_tag, summary = summarize_event_activity(matched, friends, friend_counts)
            top_items = sorted(matched, key=lambda m: (m.score or 0.0), reverse=True)[:4]
            event_activities.append(
                schemas.WrappedEventActivity(
                    id=str(ev.id),
                    title=ev.title,
                    stage=ev.stage,
                    start_at=ev.start_at,
                    end_at=ev.end_at,
                    is_auto=False,
                    photo_count=len(matched),
                    vibe_tag=vibe_tag,
                    summary=summary,
                    with_friends=friends,
                    photos=[media_out(m, me, is_favorited=m.id in fav_ids) for m in top_items],
                )
            )
    else:
        for key, title, stage, start_at, end_at, matched in build_auto_chapters(my_media, tz):
            friend_counts = _event_friends(matched)
            friends = [n for n, _ in friend_counts]
            vibe_tag, summary = summarize_event_activity(matched, friends, friend_counts)
            top_items = sorted(matched, key=lambda m: (m.score or 0.0), reverse=True)[:4]
            event_activities.append(
                schemas.WrappedEventActivity(
                    id=key,
                    title=title,
                    stage=stage,
                    start_at=start_at,
                    end_at=end_at,
                    is_auto=True,
                    photo_count=len(matched),
                    vibe_tag=vibe_tag,
                    summary=summary,
                    with_friends=friends,
                    photos=[media_out(m, me, is_favorited=m.id in fav_ids) for m in top_items],
                )
            )

    unique_friends = len(
        {
            uid
            for mid in (visible_me_in_ids or set(my_media_ids))
            for uid in people_by_media.get(mid, set())
            if uid != me.id and uid in members_by_id
        }
    )

    stats = schemas.WrappedStats(
        total_memories=len(my_media),
        photos_of_me=len(visible_me_in_ids),
        uploads=sum(1 for m in my_media if m.uploader_id == me.id),
        videos=sum(1 for m in my_media if m.kind == "video"),
        favorites=total_favorites,
        tagged_by_friends=0,
        unique_friends=unique_friends,
        peak_hour=peak_hour_str,
    )
    persona, persona_sub = compute_persona(stats, top_friends, peak_hour_int)

    return schemas.WrappedOut(
        festival=festival_out(festival),
        member=member_out(me),
        persona=persona,
        persona_sub=persona_sub,
        stats=stats,
        top_friends=top_friends,
        biggest_group_photo=media_out(biggest_group, me, is_favorited=biggest_group.id in fav_ids)
        if biggest_group
        else None,
        biggest_group_faces=biggest_group_faces,
        best_shot=media_out(best_shot, me, is_favorited=best_shot.id in fav_ids) if best_shot else None,
        events=event_activities,
        has_custom_schedule=has_custom_schedule,
    )

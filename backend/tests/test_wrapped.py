import uuid
from datetime import UTC, datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import numpy as np

from app import schemas
from app.routers.wrapped import (
    build_auto_chapters,
    compute_persona,
    detect_visual_duo,
    rank_co_stars,
    summarize_event_activity,
)


def _face(seed: int, blocked: bool = False):
    rng = np.random.default_rng(seed)
    v = rng.standard_normal(512).astype(np.float32)
    v /= np.linalg.norm(v)
    return SimpleNamespace(emb=v.tolist(), search_blocked=blocked)


def _media(
    *,
    kind: str = "photo",
    phase: str = "during",
    taken_at: datetime | None = None,
    score: float = 0.7,
    scores: dict | None = None,
    faces=None,
    thumb_key: str | None = "t.webp",
):
    ts = taken_at or datetime(2026, 7, 18, 20, 0, tzinfo=UTC)
    if isinstance(faces, int):
        face_list = [_face(i + 1) for i in range(faces)]
    else:
        face_list = faces if faces is not None else [_face(1)]
    return SimpleNamespace(
        id=uuid.uuid4(),
        kind=kind,
        phase=phase,
        taken_at=ts,
        created_at=ts,
        score=score,
        scores=scores or {"vibe": 0.4, "people": 0.4, "aesthetic": 0.4},
        faces=face_list,
        thumb_key=thumb_key,
    )


def _member(nick: str):
    return SimpleNamespace(id=uuid.uuid4(), nickname=nick, discoverable=True)


def test_summarize_event_activity_empty():
    tag, summary = summarize_event_activity([], [])
    assert tag == "Phone in pocket"
    assert "offline" in summary.lower()


def test_summarize_event_activity_stage_vibe_with_friends():
    items = [
        _media(scores={"vibe": 0.75, "people": 0.4, "aesthetic": 0.5}),
        _media(scores={"vibe": 0.65, "people": 0.5, "aesthetic": 0.6}),
    ]
    tag, summary = summarize_event_activity(items, ["Alex", "Mara"])
    assert tag == "Front-row energy"
    assert "Alex & Mara" in summary
    assert "2 photos" in summary


def test_summarize_event_activity_partial_friend_count():
    items = [_media(), _media(), _media(), _media()]
    tag, summary = summarize_event_activity(items, ["Denis"], [("Denis", 2)])
    assert tag == "Duo vibes"
    assert summary == "4 photos (2 with Denis)."


def test_password_hash_and_verify():
    from app.auth import hash_password, verify_password

    h = hash_password("festival2026!")
    assert h.startswith("scrypt$")
    assert verify_password("festival2026!", h) is True
    assert verify_password("wrong", h) is False


def test_summarize_event_activity_video_heavy():
    items = [_media(kind="video"), _media(kind="video"), _media(kind="photo")]
    tag, summary = summarize_event_activity(items, ["Denis"])
    assert tag == "Filming the drop"
    assert "Denis" in summary
    assert "2 clips" in summary


def test_rank_co_stars_orders_by_shared_count_and_excludes_self():
    me = _member("Floris")
    alex = _member("Alex")
    mara = _member("Mara")
    m1 = _media(score=0.9)
    m2 = _media(score=0.6)
    m3 = _media(score=0.8)
    media_by_id = {m.id: m for m in (m1, m2, m3)}
    people_by_media = {
        m1.id: {me.id, alex.id, mara.id},
        m2.id: {me.id, alex.id},
        m3.id: {me.id, mara.id, alex.id},
    }
    members_by_id = {alex.id: alex, mara.id: mara}

    ranked = rank_co_stars(media_by_id, {m1.id, m2.id, m3.id}, people_by_media, members_by_id, me.id)
    assert [c.member.nickname for c in ranked if c.member] == ["Alex", "Mara"]
    assert ranked[0].shared_count == 3
    assert ranked[1].shared_count == 2
    assert len(ranked[0].sample_thumbs) == 3
    assert ranked[0].sample_media_ids[0] == m1.id


def test_detect_visual_duo_finds_recurring_face_without_tags():
    # Me (seed 10) appears in 4 photos; Duo (seed 20) appears in 3 of them; Stranger (seed 30) in 1;
    # Blocked person (seed 40) in 4 photos must be ignored.
    me_f = _face(10)
    duo_f = _face(20)
    stranger_f = _face(30)
    blocked_f = _face(40, blocked=True)

    p1 = _media(score=0.9, faces=[me_f, duo_f, blocked_f])
    p2 = _media(score=0.7, faces=[me_f, duo_f, blocked_f])
    p3 = _media(score=0.8, faces=[me_f, duo_f, stranger_f, blocked_f])
    p4 = _media(score=0.5, faces=[me_f, blocked_f])

    duo = detect_visual_duo([p1, p2, p3, p4])
    assert duo is not None
    assert duo.member is None
    assert duo.shared_count == 3
    assert set(duo.sample_media_ids) == {p1.id, p2.id, p3.id}


def test_build_auto_chapters_groups_by_phase_and_time_of_day():
    tz = ZoneInfo("Europe/Bucharest")
    pre = _media(phase="pre", taken_at=datetime(2026, 7, 17, 15, 0, tzinfo=tz))
    golden = _media(phase="during", taken_at=datetime(2026, 7, 18, 19, 30, tzinfo=tz))
    peak = _media(phase="during", taken_at=datetime(2026, 7, 18, 23, 15, tzinfo=tz))
    post = _media(phase="post", taken_at=datetime(2026, 7, 20, 11, 0, tzinfo=tz))

    chapters = build_auto_chapters([post, peak, pre, golden], tz)
    assert [c[1] for c in chapters] == [
        "Before the Gates",
        "Golden Hour",
        "Peak Night & Headliners",
        "Aftermath & Recovery",
    ]


def test_compute_persona_variants():
    base = schemas.WrappedStats(
        total_memories=10,
        photos_of_me=4,
        uploads=6,
        videos=1,
        favorites=2,
        tagged_by_friends=0,
        unique_friends=1,
        peak_hour="23:00",
    )
    duo = [
        schemas.WrappedCoStar(
            member=None,
            shared_count=4,
            sample_thumbs=[],
            sample_media_ids=[],
        )
    ]
    persona, sub = compute_persona(base, duo, 23)
    assert persona == "Dynamic Duo"
    assert "duo" in sub.lower()

    night_owl_stats = base.model_copy(update={"uploads": 3, "photos_of_me": 3, "unique_friends": 0})
    persona_night, _ = compute_persona(night_owl_stats, [], 23)
    assert persona_night == "Night Owl"

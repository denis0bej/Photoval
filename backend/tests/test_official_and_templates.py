"""Multi-account tests for Official Photographer badge & Remotion/Python render coexistence."""

import io
import uuid
from datetime import UTC, datetime, timedelta

import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

from app import storage
from app.auth import new_token
from app.config import get_settings
from app.db import Base, get_db
from app.main import app
from app.models import Festival, Media, Member, Track
from app.queue import enqueue_render
from worker.render import decor
from worker.render.edit_config import build_edit_config
from worker.render.job import load_candidates, make_plan


@pytest.fixture(scope="module")
def sessions():
    url = make_url(get_settings().database_url)
    name = f"photoval_feat_{uuid.uuid4().hex[:8]}"
    server = create_engine(url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    try:
        with server.connect() as c:
            c.execute(text(f"CREATE DATABASE {name}"))
    except OperationalError:
        pytest.skip("Postgres is not running (docker compose up -d)")
    engine = create_engine(url.set(database=name))
    with engine.begin() as c:
        c.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
    Base.metadata.create_all(engine)
    yield sessionmaker(engine)
    engine.dispose()
    with server.connect() as c:
        c.execute(text(f"DROP DATABASE {name} WITH (FORCE)"))
    server.dispose()


@pytest.fixture(autouse=True)
def isolate(sessions, monkeypatch):
    def db():
        with sessions() as s:
            yield s

    app.dependency_overrides[get_db] = db
    monkeypatch.setattr(storage, "put_file", lambda *a, **k: None)
    monkeypatch.setattr("app.routers.renders.enqueue_render", lambda *_a, **_k: None)
    _ = enqueue_render
    yield
    app.dependency_overrides.clear()


def _signup_org(email: str) -> TestClient:
    c = TestClient(app)
    r = c.post("/api/organizers/signup", json={"name": "Org", "email": email, "password": "correct-horse"})
    assert r.status_code == 200, r.text
    return c


def test_official_photographer_badge_multi_account(sessions):
    org1 = _signup_org(f"org1_{uuid.uuid4().hex[:6]}@example.com")
    org2 = _signup_org(f"org2_{uuid.uuid4().hex[:6]}@example.com")

    now = datetime(2026, 8, 7, 14, 0, tzinfo=UTC)
    f_res = org1.post(
        "/api/admin/festivals",
        data={
            "name": "Badge Fest",
            "start_at": now.isoformat(),
            "end_at": (now + timedelta(days=2)).isoformat(),
        },
        files={"logo": ("logo.png", io.BytesIO(b"pngdata"), "image/png")},
    )
    assert f_res.status_code == 200, f_res.text
    fest = f_res.json()

    # Two distinct attendee accounts join
    fan = TestClient(app)
    j1 = fan.post(
        f"/api/festivals/{fest['code']}/join",
        json={"nickname": "OfficialCam", "password": "pass1234", "mode": "signup"},
    )
    assert j1.status_code == 200, j1.text
    cam_tok = j1.json()["token"]
    cam_id = j1.json()["member"]["id"]

    j2 = fan.post(
        f"/api/festivals/{fest['code']}/join",
        json={"nickname": "NormalFan", "password": "pass1234", "mode": "signup"},
    )
    assert j2.status_code == 200, j2.text
    fan_tok = j2.json()["token"]
    fan_id = j2.json()["member"]["id"]

    # Second organizer cannot read or modify org1's members
    assert org2.get(f"/api/admin/festivals/{fest['id']}/members").status_code == 404
    assert (
        org2.patch(
            f"/api/admin/festivals/{fest['id']}/members/{cam_id}", json={"is_official": True}
        ).status_code
        == 404
    )

    # Org1 grants badge to OfficialCam
    p = org1.patch(f"/api/admin/festivals/{fest['id']}/members/{cam_id}", json={"is_official": True})
    assert p.status_code == 200 and p.json()["is_official"] is True

    members_list = org1.get(f"/api/admin/festivals/{fest['id']}/members").json()
    assert [m["nickname"] for m in members_list] == ["OfficialCam", "NormalFan"]

    # Seed one ready photo for each user
    with sessions() as db:
        fid = uuid.UUID(fest["id"])
        db.add_all(
            [
                Media(
                    festival_id=fid,
                    uploader_id=uuid.UUID(cam_id),
                    kind="photo",
                    key="cam.jpg",
                    phase="during",
                    taken_at=now,
                    status="ready",
                ),
                Media(
                    festival_id=fid,
                    uploader_id=uuid.UUID(fan_id),
                    kind="photo",
                    key="fan.jpg",
                    phase="during",
                    taken_at=now - timedelta(minutes=1),
                    status="ready",
                ),
            ]
        )
        db.commit()

    feed = fan.get("/api/media", headers={"Authorization": f"Bearer {fan_tok}"}).json()["items"]
    by_nick = {it["uploader"]["nickname"]: it["uploader"]["is_official"] for it in feed}
    assert by_nick == {"OfficialCam": True, "NormalFan": False}

    # Revoke badge
    p2 = org1.patch(f"/api/admin/festivals/{fest['id']}/members/{cam_id}", json={"is_official": False})
    assert p2.status_code == 200 and p2.json()["is_official"] is False
    feed2 = fan.get("/api/media", headers={"Authorization": f"Bearer {cam_tok}"}).json()["items"]
    assert all(it["uploader"]["is_official"] is False for it in feed2)


def test_template_and_python_coexistence_and_privacy(sessions):
    base = datetime(2026, 8, 7, 16, 0, tzinfo=UTC)
    tok_a, hash_a = new_token()
    tok_b, hash_b = new_token()
    with sessions() as db:
        fest = Festival(
            name="Mix Fest",
            code=f"MX{uuid.uuid4().hex[:4]}",
            start_at=base,
            end_at=base + timedelta(days=2),
        )
        db.add(fest)
        db.flush()
        alice = Member(festival_id=fest.id, nickname="Alice", token_hash=hash_a)
        bob = Member(festival_id=fest.id, nickname="Bob", token_hash=hash_b)
        db.add_all([alice, bob])
        db.flush()

        beats = [round(i * 0.5, 2) for i in range(120)]
        track = Track(
            festival_id=fest.id,
            title="Demo Beat",
            key="track.mp3",
            status="ready",
            bpm=120.0,
            duration=60.0,
            beats=beats,
            downbeats=beats[::4],
            beat_strengths=[0.9 if i % 4 == 0 else 0.5 for i in range(len(beats))],
        )
        db.add(track)

        emb = np.zeros(768, dtype=np.float32)
        emb[0] = 1.0
        pub_ids: list[uuid.UUID] = []
        for idx in range(12):
            v = emb.copy()
            v[idx + 1] = 0.2
            m = Media(
                festival_id=fest.id,
                uploader_id=bob.id,
                kind="photo",
                key=f"p{idx}.jpg",
                phase="during",
                taken_at=base + timedelta(minutes=idx),
                status="ready",
                score=0.8,
                clip_emb=v.tolist(),
            )
            db.add(m)
            db.flush()
            pub_ids.append(m.id)
        priv_bob = Media(
            festival_id=fest.id,
            uploader_id=bob.id,
            kind="photo",
            key="priv.jpg",
            phase="during",
            taken_at=base + timedelta(minutes=99),
            is_private=True,
            status="ready",
            score=0.9,
            clip_emb=emb.tolist(),
        )
        db.add(priv_bob)
        db.commit()
        priv_id = priv_bob.id
        fid, alice_id = fest.id, alice.id

    client = TestClient(app)
    hdr_a = {"Authorization": f"Bearer {tok_a}"}

    # Alice has 0 personal uploads/appearances, yet explicit gallery picks work for Remotion template!
    r_cin = client.post(
        "/api/renders",
        headers=hdr_a,
        json={"kind": "story", "template": "cinema_recap", "media_ids": [str(i) for i in pub_ids]},
    )
    assert r_cin.status_code == 200, r_cin.text
    assert r_cin.json()["template"] == "cinema_recap"

    # Second simultaneous classic hype edit with Bob's explicit gallery pick works cleanly too
    r_hyp = client.post(
        "/api/renders",
        headers=hdr_a,
        json={"kind": "hype", "media_ids": [str(i) for i in pub_ids[:6]]},
    )
    assert r_hyp.status_code == 200, r_hyp.text
    assert r_hyp.json()["template"] is None

    with sessions() as db:
        f = db.get(Festival, fid)
        # Alice trying to inject Bob's private photo in media_ids must exclude it
        cands = load_candidates(db, fid, alice_id, allow_gallery=True)
        assert priv_id not in {c.id for c in cands}

        # Cinema Recap keeps all 12 explicit shots in exact order with no title cards
        plan_cin = make_plan(
            db,
            f,
            "story",
            alice_id,
            {"template": "cinema_recap", "media_ids": [str(i) for i in pub_ids] + [str(priv_id)]},
            seed="s1",
        )
        assert [c.id for c in plan_cin.items] == pub_ids
        assert all(seg.kind != "title" for seg in plan_cin.timeline.segments)
        assert len(plan_cin.timeline.segments) == 12

        # Convert to Remotion EditConfig cleanly
        from worker.render.edit_config import MediaAssetMeta

        meta = {
            c.id: MediaAssetMeta(file=f"{c.id}.jpg", width=1080, height=1920, face_boxes=[])
            for c in plan_cin.items
        }
        cfg = build_edit_config(
            tl=plan_cin.timeline,
            theme=decor.load_theme(f, [], None),
            media_meta=meta,
            audio_file="track.mp3",
            seed="s1",
            kind="story",
            template="cinema_recap",
            creator="Alice",
            force_cover=True,
        )
        assert cfg.template == "cinema_recap"
        assert len(cfg.segments) == 12
        assert all(s.layout == "cover" for s in cfg.segments)

        # Classic Story (template=None) still emits Python title cards
        plan_classic = make_plan(
            db,
            f,
            "story",
            alice_id,
            {"media_ids": [str(i) for i in pub_ids[:4]]},
            seed="s2",
        )
        assert any(seg.kind == "title" for seg in plan_classic.timeline.segments)

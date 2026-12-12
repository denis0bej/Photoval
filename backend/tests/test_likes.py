"""Tests for photo likes (`like_count`) and most-liked gallery ordering."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

from app.auth import new_token
from app.config import get_settings
from app.db import Base, get_db
from app.main import app
from app.models import Festival, Media, Member


@pytest.fixture(scope="module")
def sessions():
    url = make_url(get_settings().database_url)
    name = f"photoval_likes_{uuid.uuid4().hex[:8]}"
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
def isolate(sessions):
    def db():
        with sessions() as s:
            yield s

    app.dependency_overrides[get_db] = db
    yield
    app.dependency_overrides.clear()


def _seed_gallery(sessions):
    base = datetime(2026, 8, 7, 20, 0, tzinfo=UTC)
    tok_a, hash_a = new_token()
    tok_b, hash_b = new_token()
    with sessions() as db:
        fest = Festival(name="Like Fest", code=f"LK{uuid.uuid4().hex[:4]}", start_at=base, end_at=base)
        db.add(fest)
        db.flush()
        alice = Member(festival_id=fest.id, nickname="Alice", token_hash=hash_a)
        bob = Member(festival_id=fest.id, nickname="Bob", token_hash=hash_b)
        db.add_all([alice, bob])
        db.flush()

        # Newer item is m_new, older items are m_mid and m_old; private_bob is hidden from Alice.
        m_old = Media(
            festival_id=fest.id,
            uploader_id=alice.id,
            kind="photo",
            key="old.jpg",
            phase="during",
            taken_at=base,
            status="ready",
        )
        m_mid = Media(
            festival_id=fest.id,
            uploader_id=bob.id,
            kind="photo",
            key="mid.jpg",
            phase="pre",
            taken_at=base + timedelta(minutes=10),
            status="ready",
        )
        m_new = Media(
            festival_id=fest.id,
            uploader_id=alice.id,
            kind="photo",
            key="new.jpg",
            phase="during",
            taken_at=base + timedelta(minutes=20),
            status="ready",
        )
        m_priv = Media(
            festival_id=fest.id,
            uploader_id=bob.id,
            kind="photo",
            key="priv.jpg",
            phase="during",
            taken_at=base + timedelta(minutes=30),
            is_private=True,
            status="ready",
        )
        db.add_all([m_old, m_mid, m_new, m_priv])
        db.commit()
        return tok_a, tok_b, str(m_old.id), str(m_mid.id), str(m_new.id), str(m_priv.id)


def test_likes_count_idempotency_and_gallery_sort(sessions):
    tok_a, tok_b, old_id, mid_id, new_id, priv_id = _seed_gallery(sessions)
    client = TestClient(app)
    hdr_a = {"Authorization": f"Bearer {tok_a}"}
    hdr_b = {"Authorization": f"Bearer {tok_b}"}

    # Baseline order with 0 likes: newest first, Bob's private hidden from Alice
    r0 = client.get("/api/media", headers=hdr_a)
    assert r0.status_code == 200
    assert [it["id"] for it in r0.json()["items"]] == [new_id, mid_id, old_id]
    assert all(it["like_count"] == 0 for it in r0.json()["items"])

    # Alice likes old_id twice (idempotent) + Bob likes old_id -> 2 likes
    assert client.post(f"/api/media/{old_id}/favorite", headers=hdr_a).status_code == 204
    assert client.post(f"/api/media/{old_id}/favorite", headers=hdr_a).status_code == 204
    assert client.post(f"/api/media/{old_id}/favorite", headers=hdr_b).status_code == 204

    # Bob likes mid_id -> 1 like
    assert client.post(f"/api/media/{mid_id}/favorite", headers=hdr_b).status_code == 204

    # Alice cannot like Bob's private item
    assert client.post(f"/api/media/{priv_id}/favorite", headers=hdr_a).status_code == 404

    # Gallery order now: old_id (2), mid_id (1), new_id (0)
    r1 = client.get("/api/media", headers=hdr_a)
    assert r1.status_code == 200
    items1 = r1.json()["items"]
    assert [(it["id"], it["like_count"], it["is_favorited"]) for it in items1] == [
        (old_id, 2, True),
        (mid_id, 1, False),
        (new_id, 0, False),
    ]

    # Phase filter still works together with like sorting
    r_during = client.get("/api/media?phase=during", headers=hdr_a)
    assert r_during.status_code == 200
    assert [it["id"] for it in r_during.json()["items"]] == [old_id, new_id]

    # Detail endpoint exposes accurate like_count
    d = client.get(f"/api/media/{old_id}", headers=hdr_a)
    assert d.status_code == 200
    assert d.json()["like_count"] == 2
    assert d.json()["is_favorited"] is True

    # Alice unlikes old_id -> tied at 1 like between mid_id (newer) and old_id (older)
    assert client.delete(f"/api/media/{old_id}/favorite", headers=hdr_a).status_code == 204
    r2 = client.get("/api/media", headers=hdr_a)
    assert r2.status_code == 200
    assert [(it["id"], it["like_count"]) for it in r2.json()["items"]] == [
        (mid_id, 1),
        (old_id, 1),
        (new_id, 0),
    ]

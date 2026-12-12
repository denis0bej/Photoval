"""Tests for GET /api/me/photos/download (ZIP export of 'Photos of me' with privacy enforcement)."""

import io
import uuid
import zipfile
from datetime import UTC, datetime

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
from app.models import Appearance, Festival, Media, Member


@pytest.fixture(scope="module")
def sessions():
    url = make_url(get_settings().database_url)
    name = f"photoval_dl_{uuid.uuid4().hex[:8]}"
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


def _seed_pair(sessions):
    now = datetime(2026, 8, 7, 21, 30, tzinfo=UTC)
    tok_a, hash_a = new_token()
    tok_b, hash_b = new_token()
    with sessions() as db:
        fest = Festival(name="Zip Fest", code="ZIP001", start_at=now, end_at=now)
        db.add(fest)
        db.flush()
        alice = Member(festival_id=fest.id, nickname="Alice", token_hash=hash_a)
        bob = Member(festival_id=fest.id, nickname="Bob", token_hash=hash_b)
        db.add_all([alice, bob])
        db.flush()

        pub = Media(
            festival_id=fest.id,
            uploader_id=bob.id,
            kind="photo",
            key="zip/pub.jpg",
            content_type="image/jpeg",
            taken_at=now,
            status="ready",
            is_private=False,
        )
        own_priv = Media(
            festival_id=fest.id,
            uploader_id=alice.id,
            kind="video",
            key="zip/own.mp4",
            content_type="video/mp4",
            taken_at=now,
            status="ready",
            is_private=True,
        )
        bobs_priv = Media(
            festival_id=fest.id,
            uploader_id=bob.id,
            kind="photo",
            key="zip/secret.jpg",
            content_type="image/jpeg",
            taken_at=now,
            status="ready",
            is_private=True,
        )
        pending = Media(
            festival_id=fest.id,
            uploader_id=bob.id,
            kind="photo",
            key="zip/pending.jpg",
            content_type="image/jpeg",
            taken_at=now,
            status="pending",
            is_private=False,
        )
        db.add_all([pub, own_priv, bobs_priv, pending])
        db.flush()
        for m in (pub, own_priv, bobs_priv, pending):
            db.add(Appearance(member_id=alice.id, media_id=m.id, source="search"))
        db.commit()
    return tok_a, tok_b


def test_download_my_photos_zip_and_privacy(sessions, monkeypatch):
    tok_a, tok_b = _seed_pair(sessions)
    blobs = {
        "zip/pub.jpg": b"public-jpeg-bytes",
        "zip/own.mp4": b"own-private-video-bytes",
        "zip/secret.jpg": b"bobs-secret-bytes",
    }
    monkeypatch.setattr(storage, "get_stream", lambda key, byte_range=None: {"Body": io.BytesIO(blobs[key])})

    client = TestClient(app)

    # Unauthenticated -> 401
    assert client.get("/api/me/photos/download").status_code == 401

    # Member with no appearances -> 404
    empty = client.get("/api/me/photos/download", headers={"Authorization": f"Bearer {tok_b}"})
    assert empty.status_code == 404

    # Alice gets public photo + her own private video, NEVER Bob's private photo or pending item
    r = client.get("/api/me/photos/download", headers={"Authorization": f"Bearer {tok_a}"})
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/zip"
    assert "photoval-zip001-photos-of-me.zip" in r.headers["content-disposition"]

    with zipfile.ZipFile(io.BytesIO(r.content)) as zf:
        names = zf.namelist()
        assert len(names) == 2
        contents = {zf.read(n) for n in names}
        assert contents == {b"public-jpeg-bytes", b"own-private-video-bytes"}
        assert b"bobs-secret-bytes" not in contents

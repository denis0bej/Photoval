"""Organizer accounts and festival ownership, against a throwaway database on the local Postgres."""

import io
import uuid

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

from app import storage
from app.config import get_settings
from app.db import Base, get_db
from app.main import app
from app.models import Render
from app.routers import admin, organizers


@pytest.fixture(scope="module")
def sessions():
    url = make_url(get_settings().database_url)
    name = f"photoval_test_{uuid.uuid4().hex[:8]}"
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
    organizers._failures.clear()
    yield
    app.dependency_overrides.clear()


def signup(email: str | None = None, password: str = "correct-horse") -> TestClient:
    client = TestClient(app)
    email = email or f"{uuid.uuid4().hex}@example.com"
    r = client.post("/api/organizers/signup", json={"name": "Org", "email": email, "password": password})
    assert r.status_code == 200, r.text
    return client


def create_festival(client: TestClient) -> dict:
    r = client.post(
        "/api/admin/festivals",
        data={"name": "Fest", "start_at": "2026-08-06T12:00:00Z", "end_at": "2026-08-09T12:00:00Z"},
        files={"logo": ("logo.png", io.BytesIO(b"png"), "image/png")},
    )
    assert r.status_code == 200, r.text
    return r.json()


def test_signup_login_logout():
    client = signup("Ana@Example.com")
    assert client.get("/api/organizers/me").json()["email"] == "ana@example.com"
    cookie = client.cookies.get("pv_org")

    assert client.post("/api/organizers/logout").status_code == 204
    assert client.get("/api/organizers/me").status_code == 401
    # the server forgot the session too, not just the browser
    replay = TestClient(app, cookies={"pv_org": cookie})
    assert replay.get("/api/organizers/me").status_code == 401

    login = {"email": "ANA@example.com", "password": "correct-horse"}
    assert client.post("/api/organizers/login", json=login).status_code == 200
    assert client.get("/api/organizers/me").status_code == 200


def test_signup_rejects_duplicates_and_weak_input():
    signup("dup@example.com")
    client = TestClient(app)
    body = {"name": "Org", "email": "DUP@example.com", "password": "correct-horse"}
    assert client.post("/api/organizers/signup", json=body).status_code == 409
    for bad in ({"password": "short"}, {"email": "nope"}, {"name": "   "}):
        r = client.post("/api/organizers/signup", json={**body, "email": "new@example.com", **bad})
        assert r.status_code == 422, bad


def test_login_gives_one_error_and_throttles():
    signup("thr@example.com")
    client = TestClient(app)
    wrong = client.post("/api/organizers/login", json={"email": "thr@example.com", "password": "wrong-pass"})
    unknown = client.post(
        "/api/organizers/login", json={"email": "who@example.com", "password": "wrong-pass"}
    )
    assert (wrong.status_code, wrong.json()) == (unknown.status_code, unknown.json())
    assert wrong.status_code == 401
    for _ in range(organizers.MAX_FAILURES - 1):
        client.post("/api/organizers/login", json={"email": "thr@example.com", "password": "wrong-pass"})
    right = {"email": "thr@example.com", "password": "correct-horse"}
    assert client.post("/api/organizers/login", json=right).status_code == 429


def test_each_organizer_sees_only_their_festivals():
    a, b = signup(), signup()
    mine = create_festival(a)
    assert [f["id"] for f in a.get("/api/admin/festivals").json()] == [mine["id"]]
    assert b.get("/api/admin/festivals").json() == []
    assert a.get(f"/api/admin/festivals/{mine['id']}/stats").status_code == 200


def admin_requests(festival_id: str, render_id: str):
    """Every /admin route that names a festival or a render, so new routes are covered automatically."""
    params = {
        "festival_id": festival_id,
        "render_id": render_id,
        "asset_id": str(uuid.uuid4()),
        "track_id": str(uuid.uuid4()),
        "event_id": str(uuid.uuid4()),
        "member_id": str(uuid.uuid4()),
    }
    for route in admin.router.routes:
        assert isinstance(route, APIRoute)
        if "{" not in route.path:
            continue
        for method in route.methods:
            yield method, "/api" + route.path.format(**params)


FILES = {
    "logo": ("logo.png", b"png", "image/png"),
    "file": ("a.mp3", b"mp3", "audio/mpeg"),
}


def test_other_organizers_and_visitors_cannot_touch_a_festival(sessions):
    owner, other = signup(), signup()
    festival = create_festival(owner)
    with sessions() as s:
        render = Render(festival_id=uuid.UUID(festival["id"]), kind="recap", output_key="x", status="done")
        s.add(render)
        s.commit()
        render_id = str(render.id)

    requests = list(admin_requests(festival["id"], render_id))
    assert len(requests) >= 13
    anonymous = TestClient(app)
    event_body = {
        "title": "Set",
        "start_at": "2026-08-06T14:00:00Z",
        "end_at": "2026-08-06T16:00:00Z",
    }
    for method, url in requests:
        if url.endswith("/events") and method == "POST":
            kwargs = {"json": event_body}
        elif "/members/" in url and method == "PATCH":
            kwargs = {"json": {"is_official": True}}
        else:
            kwargs = {"files": FILES}
        assert other.request(method, url, **kwargs).status_code == 404, (method, url)
        assert anonymous.request(method, url, **kwargs).status_code == 401, (method, url)
    assert anonymous.get("/api/admin/festivals").status_code == 401

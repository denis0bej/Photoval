"""Tests for join QR code URL resolution (PUBLIC_URL, live tunnel_url.txt, and Host fallback)."""

import uuid
from types import SimpleNamespace

import cv2
import numpy as np
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import get_db
from app.main import app
from app.routers import festivals


def _decode_qr(png_bytes: bytes) -> str:
    arr = np.frombuffer(png_bytes, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    assert img is not None
    data, _, _ = cv2.QRCodeDetector().detectAndDecode(img)
    return data


def _patch_env(monkeypatch, *, public_url: str, url_file):
    settings = Settings(public_url=public_url, public_url_file=url_file)
    monkeypatch.setattr(festivals, "get_settings", lambda: settings)
    monkeypatch.setattr(
        festivals,
        "get_festival_by_code",
        lambda db, code: SimpleNamespace(id=uuid.uuid4(), code=code.upper()),
    )

    def _dummy_db():
        yield None

    app.dependency_overrides[get_db] = _dummy_db


def test_qr_prefers_explicit_public_url(monkeypatch, tmp_path):
    tunnel_file = tmp_path / "tunnel_url.txt"
    tunnel_file.write_text("https://from-file.trycloudflare.com\n", encoding="utf-8")
    _patch_env(monkeypatch, public_url="https://explicit.trycloudflare.com/", url_file=tunnel_file)
    try:
        client = TestClient(app)
        info = client.get("/api/public-url")
        assert info.status_code == 200
        assert info.json() == {"url": "https://explicit.trycloudflare.com", "is_tunnel": True}

        r = client.get("/api/festivals/DEMO26/qr.png")
        assert r.status_code == 200
        assert r.headers["cache-control"] == "no-store"
        assert _decode_qr(r.content) == "https://explicit.trycloudflare.com/f/DEMO26"
    finally:
        app.dependency_overrides.clear()


def test_qr_reads_live_tunnel_file_and_updates_without_restart(monkeypatch, tmp_path):
    tunnel_file = tmp_path / "tunnel_url.txt"
    tunnel_file.write_text("https://first-tunnel.trycloudflare.com\n", encoding="utf-8")
    _patch_env(monkeypatch, public_url="", url_file=tunnel_file)
    try:
        client = TestClient(app)
        r1 = client.get("/api/festivals/DEMO26/qr.png")
        assert _decode_qr(r1.content) == "https://first-tunnel.trycloudflare.com/f/DEMO26"

        tunnel_file.write_text("https://second-tunnel.trycloudflare.com/\n", encoding="utf-8")
        r2 = client.get("/api/festivals/DEMO26/qr.png")
        assert _decode_qr(r2.content) == "https://second-tunnel.trycloudflare.com/f/DEMO26"
        assert client.get("/api/public-url").json() == {
            "url": "https://second-tunnel.trycloudflare.com",
            "is_tunnel": True,
        }
    finally:
        app.dependency_overrides.clear()


def test_qr_falls_back_to_forwarded_headers_or_local_host(monkeypatch, tmp_path):
    missing_file = tmp_path / "tunnel_url.txt"
    _patch_env(monkeypatch, public_url="", url_file=missing_file)
    try:
        client = TestClient(app)
        proxied = client.get(
            "/api/festivals/DEMO26/qr.png",
            headers={"x-forwarded-proto": "https", "x-forwarded-host": "abc-123.trycloudflare.com"},
        )
        assert _decode_qr(proxied.content) == "https://abc-123.trycloudflare.com/f/DEMO26"
        assert client.get(
            "/api/public-url",
            headers={"x-forwarded-proto": "https", "x-forwarded-host": "abc-123.trycloudflare.com"},
        ).json() == {"url": "https://abc-123.trycloudflare.com", "is_tunnel": True}

        local = client.get("/api/public-url", headers={"host": "localhost:8080"})
        assert local.json() == {"url": "http://localhost:8080", "is_tunnel": False}
    finally:
        app.dependency_overrides.clear()

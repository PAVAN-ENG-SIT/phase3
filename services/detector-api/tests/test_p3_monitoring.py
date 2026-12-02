import os
import sys
from pathlib import Path
from unittest.mock import MagicMock

from fastapi.testclient import TestClient

os.environ.setdefault("DATABASE_URL", "postgresql+psycopg://test:test@localhost:5432/test")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main  # noqa: E402


def test_post_alerts_503_when_watchman_service_key_unset(monkeypatch):
    monkeypatch.delenv("WATCHMAN_SERVICE_KEY", raising=False)
    client = TestClient(main.app)
    r = client.post("/alerts", json={"alert_id": "a1"}, headers={"X-Watchman-Key": "any"})
    assert r.status_code == 503


def test_post_alerts_401_without_watchman_key(monkeypatch):
    monkeypatch.setenv("WATCHMAN_SERVICE_KEY", "wm-secret")
    client = TestClient(main.app)
    r = client.post("/alerts", json={"alert_id": "a1"})
    assert r.status_code == 401


def test_post_alerts_401_with_wrong_watchman_key(monkeypatch):
    monkeypatch.setenv("WATCHMAN_SERVICE_KEY", "wm-secret")
    client = TestClient(main.app)
    r = client.post("/alerts", json={"alert_id": "a1"}, headers={"X-Watchman-Key": "wrong"})
    assert r.status_code == 401


def test_internal_endpoints_401_without_internal_key(monkeypatch):
    monkeypatch.setenv("INTERNAL_API_KEY", "int-secret")
    client = TestClient(main.app)
    assert client.put("/internal/owners/u1").status_code == 401
    assert client.put("/internal/sites/s1").status_code == 401
    assert client.delete("/internal/sites/s1").status_code == 401


def test_post_alerts_201_with_watchman_key_and_mocked_db(monkeypatch):
    monkeypatch.setenv("WATCHMAN_SERVICE_KEY", "wm-secret")
    monkeypatch.setattr(main, "create_alert_record", lambda payload, db: {**payload.model_dump(), "acknowledged_at": None, "resolved_at": None, "changed_by": None})
    app = main.app
    app.dependency_overrides[main.get_db] = lambda: MagicMock()
    try:
        client = TestClient(app)
        r = client.post(
            "/alerts",
            json={
                "alert_id": "a-wm-1",
                "timestamp": "2026-12-02T12:00:00Z",
                "site_id": "demo",
                "src_ip": "127.0.0.1",
                "threat_type": "path_scan",
                "severity": "Medium",
            },
            headers={"X-Watchman-Key": "wm-secret"},
        )
        assert r.status_code == 201
    finally:
        app.dependency_overrides.clear()

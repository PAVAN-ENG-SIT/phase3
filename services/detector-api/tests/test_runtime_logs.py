import os
import sys
from pathlib import Path
from unittest.mock import MagicMock

from fastapi.testclient import TestClient

os.environ.setdefault("DATABASE_URL", "postgresql+psycopg://test:test@localhost:5432/test")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main  # noqa: E402


def test_runtime_logs_401_without_key(monkeypatch):
    monkeypatch.setenv("DASHBOARD_API_KEY", "dash-secret")
    client = TestClient(main.app)
    assert client.get("/runtime-logs").status_code == 401


def test_runtime_logs_503_when_redis_unavailable(monkeypatch):
    monkeypatch.setenv("DASHBOARD_API_KEY", "dash-secret")
    monkeypatch.setattr(main, "get_redis_client", lambda: None)
    client = TestClient(main.app)
    r = client.get("/runtime-logs", headers={"X-Dashboard-Key": "dash-secret"})
    assert r.status_code == 503


def test_runtime_logs_returns_mapped_entries_and_filters_by_site(monkeypatch):
    monkeypatch.setenv("DASHBOARD_API_KEY", "dash-secret")
    fake_redis = MagicMock()
    fake_redis.xrevrange.return_value = [
        ("1700000002-0", {"ts": "1700000002.0", "site_id": "demo", "ip": "127.0.0.1", "method": "GET", "path": "/about", "query_length": "0", "status": "429", "duration_ms": "4.2", "bytes": "128", "user_agent": "curl/8.0"}),
        ("1700000001-0", {"ts": "1700000001.0", "site_id": "other", "ip": "10.0.0.2", "method": "POST", "path": "/login", "query_length": "2", "status": "200", "duration_ms": "9.1", "bytes": "256", "user_agent": "Mozilla"}),
    ]
    monkeypatch.setattr(main, "get_redis_client", lambda: fake_redis)
    client = TestClient(main.app)

    r = client.get("/runtime-logs?site_id=demo&limit=10", headers={"X-Dashboard-Key": "dash-secret"})
    assert r.status_code == 200
    data = r.json()
    assert len(data) == 1
    assert data[0]["site_id"] == "demo"
    assert data[0]["status"] == 429
    assert data[0]["ua"] == "curl/8.0"

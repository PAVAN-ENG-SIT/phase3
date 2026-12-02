import hashlib
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from database import SessionLocal  # noqa: E402
from main import app  # noqa: E402
from migrate_db import migrate  # noqa: E402
from models import Owner, Site, SiteKey  # noqa: E402


@pytest.fixture(scope="module", autouse=True)
def setup_db():
    migrate()


@pytest.fixture()
def seeded_site():
    owner_id = f"owner-{uuid.uuid4().hex[:8]}"
    site_id = f"site-{uuid.uuid4().hex[:8]}"
    raw_key = f"sk-{uuid.uuid4().hex}"
    revoked_raw_key = f"sk-rev-{uuid.uuid4().hex}"
    with SessionLocal() as db:
        db.add(Owner(owner_id=owner_id, name="Test Owner"))
        db.add(Site(site_id=site_id, name="Test Site", owner_id=owner_id))
        db.add(SiteKey(site_id=site_id, key_hash=hashlib.sha256(raw_key.encode()).hexdigest()))
        db.add(
            SiteKey(
                site_id=site_id,
                key_hash=hashlib.sha256(revoked_raw_key.encode()).hexdigest(),
                revoked_at=datetime.now(timezone.utc),
            )
        )
        db.commit()
    return {"owner_id": owner_id, "site_id": site_id, "key": raw_key, "revoked_key": revoked_raw_key}


def make_alert(site_id: str, **overrides) -> dict:
    base = {
        "schema_version": "1.1",
        "alert_id": uuid.uuid4().hex[:12],
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "site_id": site_id,
        "owner": "owner1",
        "src_ip": "203.0.113.10",
        "threat_type": "path_scan",
        "detected_by": "rule",
        "rule_triggered": "path_scan",
        "ml_flag": False,
        "anomaly_score": 0.5,
        "severity": "Medium",
        "features": {"n_requests": 10},
        "status": "new",
    }
    base.update(overrides)
    return base


def test_post_alerts_401_no_site_key(seeded_site, monkeypatch):
    monkeypatch.setenv("WATCHMAN_SERVICE_KEY", "test-watchman-service-key")
    client = TestClient(app)
    r = client.post("/alerts", json=make_alert(seeded_site["site_id"]))
    assert r.status_code == 401


def test_post_alerts_401_wrong_site_key(seeded_site):
    client = TestClient(app)
    r = client.post("/alerts", json=make_alert(seeded_site["site_id"]), headers={"X-Site-Key": "wrong"})
    assert r.status_code == 401


def test_post_alerts_401_revoked_site_key(seeded_site):
    client = TestClient(app)
    r = client.post("/alerts", json=make_alert(seeded_site["site_id"]), headers={"X-Site-Key": seeded_site["revoked_key"]})
    assert r.status_code == 401


def test_get_alerts_503_no_dashboard_key(monkeypatch):
    monkeypatch.delenv("DASHBOARD_API_KEY", raising=False)
    client = TestClient(app)
    assert client.get("/alerts").status_code == 503


def test_get_alerts_401_wrong_dashboard_key(monkeypatch):
    monkeypatch.setenv("DASHBOARD_API_KEY", "dash-secret")
    client = TestClient(app)
    assert client.get("/alerts", headers={"X-Dashboard-Key": "wrong"}).status_code == 401


def test_post_alerts_409_duplicate_alert_id(seeded_site):
    client = TestClient(app)
    payload = make_alert(seeded_site["site_id"])
    headers = {"X-Site-Key": seeded_site["key"]}
    assert client.post("/alerts", json=payload, headers=headers).status_code == 201
    assert client.post("/alerts", json=payload, headers=headers).status_code == 409


def test_post_alerts_422_bad_severity(seeded_site):
    client = TestClient(app)
    r = client.post("/alerts", json=make_alert(seeded_site["site_id"], severity="Extreme"), headers={"X-Site-Key": seeded_site["key"]})
    assert r.status_code == 422


def test_post_alerts_422_unknown_site(seeded_site):
    client = TestClient(app)
    r = client.post("/alerts", json=make_alert("unknown-site-xyz"), headers={"X-Site-Key": seeded_site["key"]})
    assert r.status_code in (401, 422)


def test_get_alerts_422_invalid_status_enum(monkeypatch):
    monkeypatch.setenv("DASHBOARD_API_KEY", "dash-secret")
    client = TestClient(app)
    r = client.get("/alerts?status=invalid", headers={"X-Dashboard-Key": "dash-secret"})
    assert r.status_code == 422


def test_patch_alert_sets_status_and_timestamps(seeded_site, monkeypatch):
    monkeypatch.setenv("DASHBOARD_API_KEY", "dash-secret")
    client = TestClient(app)
    payload = make_alert(seeded_site["site_id"])
    r = client.post("/alerts", json=payload, headers={"X-Site-Key": seeded_site["key"]})
    assert r.status_code == 201

    r_patch = client.patch(
        f"/alerts/{payload['alert_id']}?status=acknowledged",
        headers={"X-Dashboard-Key": "dash-secret", "X-Changed-By": "analyst"},
    )
    assert r_patch.status_code == 200
    body = r_patch.json()
    assert body["status"] == "acknowledged"
    assert body["acknowledged_at"] is not None
    assert body["changed_by"] == "analyst"


def test_watchman_heartbeat_updates_status(monkeypatch):
    monkeypatch.setenv("DASHBOARD_API_KEY", "dash-secret")
    client = TestClient(app)

    r_hb = client.post("/watchman/heartbeat", json={"consumer": "watchman-1", "mode": "rules_only"})
    assert r_hb.status_code == 200

    r_st = client.get("/watchman/status", headers={"X-Dashboard-Key": "dash-secret"})
    assert r_st.status_code == 200
    assert r_st.json()["mode"] == "rules_only"

    r_hb2 = client.post("/watchman/heartbeat", json={"consumer": "watchman-1", "mode": "hybrid"})
    assert r_hb2.status_code == 200
    assert client.get("/watchman/status", headers={"X-Dashboard-Key": "dash-secret"}).json()["mode"] == "hybrid"
def test_cross_site_alert_isolation(seeded_site, monkeypatch):
    monkeypatch.setenv("DASHBOARD_API_KEY", "dash-secret")
    client = TestClient(app)

    site_a = seeded_site
    owner_b = f"owner-{uuid.uuid4().hex[:8]}"
    site_b_id = f"site-{uuid.uuid4().hex[:8]}"
    site_b_key = f"sk-{uuid.uuid4().hex}"

    with SessionLocal() as db:
        db.add(Owner(owner_id=owner_b, name="Isolation Test Owner B"))
        db.add(Site(site_id=site_b_id, name="Isolation Test Site B", owner_id=owner_b))
        db.add(SiteKey(
            site_id=site_b_id,
            key_hash=hashlib.sha256(site_b_key.encode()).hexdigest()
        ))
        db.commit()

    alert_a = make_alert(site_a["site_id"])
    alert_b = make_alert(site_b_id)

    assert client.post(
        "/alerts", json=alert_a, headers={"X-Site-Key": site_a["key"]}
    ).status_code == 201

    assert client.post(
        "/alerts", json=alert_b, headers={"X-Site-Key": site_b_key}
    ).status_code == 201

    headers = {"X-Dashboard-Key": "dash-secret"}

    response_a = client.get(f"/sites/{site_a['site_id']}/alerts", headers=headers)
    response_b = client.get(f"/sites/{site_b_id}/alerts", headers=headers)

    assert response_a.status_code == 200
    assert response_b.status_code == 200

    ids_a = {item["alert_id"] for item in response_a.json()}
    ids_b = {item["alert_id"] for item in response_b.json()}

    assert alert_a["alert_id"] in ids_a
    assert alert_b["alert_id"] not in ids_a
    assert alert_b["alert_id"] in ids_b
    assert alert_a["alert_id"] not in ids_b

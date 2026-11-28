import hashlib
import os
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
from models import Alert, Owner, Site, SiteKey  # noqa: E402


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


def test_site_key_auth_and_validation(seeded_site, monkeypatch):
    monkeypatch.setenv("DASHBOARD_API_KEY", "dash-secret")
    client = TestClient(app)
    site_id = seeded_site["site_id"]
    valid_key = seeded_site["key"]

    # 401 no site key
    r = client.post("/alerts", json=make_alert(site_id))
    assert r.status_code == 401

    # 401 wrong key
    r = client.post("/alerts", json=make_alert(site_id), headers={"X-Site-Key": "wrong"})
    assert r.status_code == 401

    # 401 revoked key
    r = client.post("/alerts", json=make_alert(site_id), headers={"X-Site-Key": seeded_site["revoked_key"]})
    assert r.status_code == 401

    # 422 bad severity
    r = client.post("/alerts", json=make_alert(site_id, severity="Extreme"), headers={"X-Site-Key": valid_key})
    assert r.status_code == 422

    # 422 unknown site (key valid for site_id, or mismatched -> 401; test create_alert_record via unknown site)
    r = client.post("/alerts", json=make_alert("unknown-site-xyz"), headers={"X-Site-Key": valid_key})
    assert r.status_code in (401, 422)

    # 201 valid alert + 409 duplicate
    payload = make_alert(site_id)
    r = client.post("/alerts", json=payload, headers={"X-Site-Key": valid_key})
    assert r.status_code == 201
    r_dup = client.post("/alerts", json=payload, headers={"X-Site-Key": valid_key})
    assert r_dup.status_code == 409


def test_dashboard_key_status_enum_and_patch(seeded_site, monkeypatch):
    client = TestClient(app)
    site_id = seeded_site["site_id"]
    payload = make_alert(site_id)
    r = client.post("/alerts", json=payload, headers={"X-Site-Key": seeded_site["key"]})
    assert r.status_code == 201
    alert_id = payload["alert_id"]

    # 503 when DASHBOARD_API_KEY unset
    monkeypatch.delenv("DASHBOARD_API_KEY", raising=False)
    assert client.get("/alerts").status_code == 503

    # 401 wrong dashboard key
    monkeypatch.setenv("DASHBOARD_API_KEY", "dash-secret")
    assert client.get("/alerts", headers={"X-Dashboard-Key": "wrong"}).status_code == 401

    # status enum validation
    r_bad = client.get("/alerts?status=invalid", headers={"X-Dashboard-Key": "dash-secret"})
    assert r_bad.status_code == 422

    # PATCH sets status and timestamps
    r_patch = client.patch(
        f"/alerts/{alert_id}?status=acknowledged",
        headers={"X-Dashboard-Key": "dash-secret", "X-Changed-By": "analyst"},
    )
    assert r_patch.status_code == 200
    body = r_patch.json()
    assert body["status"] == "acknowledged"
    assert body["acknowledged_at"] is not None
    assert body["changed_by"] == "analyst"

import sys
from pathlib import Path
from unittest.mock import MagicMock

import pandas as pd
import pytest
import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import bridge  # noqa: E402
import detect  # noqa: E402


@pytest.fixture(scope="module")
def trained_bundle():
    csv_path = Path(__file__).resolve().parents[1] / "logs_labeled.csv"
    df = pd.read_csv(csv_path)
    f = detect.windowed_features(df)
    return detect.fit(f[f["label"] == "normal"])


def make_proxy_event(ip="203.0.113.5", site_id="demo", method="GET", path="/", query_length=0, status=200, ts=1700000010.0, **extra):
    ev = {
        "ts": str(ts),
        "site_id": site_id,
        "ip": ip,
        "method": method,
        "path": path,
        "query_length": str(query_length),
        "status": str(status),
        "bytes": "512",
        "duration_ms": "12.5",
        "user_agent": "pytest",
    }
    ev.update(extra)
    return ev


class FakeResp:
    def __init__(self, code):
        self.status_code = code
        self.text = "detail"


class FakeSession:
    def __init__(self, code):
        self.code = code

    def post(self, *args, **kwargs):
        return FakeResp(self.code)


def test_map_proxy_event():
    mapped = bridge.map_proxy_event(make_proxy_event(query_length=4))
    assert mapped is not None
    site_id, rec = mapped
    assert site_id == "demo"
    assert rec["status"] == 200
    assert rec["resp_ms"] == 12.5
    assert len(rec["query"]) == 4
    assert bridge.map_proxy_event({"ts": "not-a-float"}) is None


def test_rule_alert_from_fixed_batch(trained_bundle):
    records = [
        bridge.map_proxy_event(make_proxy_event(path=f"/p{i}", status=404, ts=1700000001.0 + i))[1]
        for i in range(10)
    ]
    alerts = detect.detect(records, trained_bundle, site_id="demo", owner="demo")
    assert len(alerts) == 1
    assert alerts[0]["threat_type"] == "path_scan"
    assert alerts[0]["detected_by"] in ("rule", "hybrid")


def test_ml_score_in_zero_one_range(trained_bundle):
    records = [
        bridge.map_proxy_event(make_proxy_event(path="/login", method="POST", status=401, ts=1700000001.0 + i * 15))[1]
        for i in range(4)
    ]
    alerts = detect.detect(records, trained_bundle, site_id="demo", owner="demo")
    assert all(0.0 <= a["anomaly_score"] <= 1.0 for a in alerts)


def test_malformed_event_counted_and_acked(trained_bundle):
    stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "retry": 0, "missing_key": 0}
    acks = bridge.process_entries([("bad-1", {"ts": "bad"})], trained_bundle, {"demo": "k1"}, "http://x/alerts", session=FakeSession(201), stats=stats)
    assert stats["malformed"] == 1
    assert acks == ["bad-1"]


def test_409_counted_as_success_and_acked(trained_bundle):
    entries = [(f"ok-{i}", make_proxy_event(path=f"/scan-{i}", status=404, ts=1700000001.0 + i)) for i in range(10)]
    stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "retry": 0, "missing_key": 0}
    acks = bridge.process_entries(entries, trained_bundle, {"demo": "k1"}, "http://x/alerts", session=FakeSession(409), stats=stats)
    assert stats["ok"] == 1
    assert len(acks) == 10


def test_5xx_keeps_events_pending(trained_bundle):
    entries = [(f"ok-{i}", make_proxy_event(path=f"/scan-{i}", status=404, ts=1700000001.0 + i)) for i in range(10)]
    stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "retry": 0, "missing_key": 0}
    acks = bridge.process_entries(entries, trained_bundle, {"demo": "k1"}, "http://x/alerts", session=FakeSession(500), stats=stats)
    assert stats["retry"] == 1
    assert acks == []


def test_422_dropped_and_acked(trained_bundle):
    entries = [(f"ok-{i}", make_proxy_event(path=f"/scan-{i}", status=404, ts=1700000001.0 + i)) for i in range(10)]
    stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "retry": 0, "missing_key": 0}
    acks = bridge.process_entries(entries, trained_bundle, {"demo": "k1"}, "http://x/alerts", session=FakeSession(422), stats=stats)
    assert stats["dropped_4xx"] == 1
    assert len(acks) == 10


def test_timeout_keeps_events_pending(trained_bundle):
    class TimeoutSession:
        def post(self, *args, **kwargs):
            raise requests.Timeout("timed out")

    entries = [(f"ok-{i}", make_proxy_event(path=f"/scan-{i}", status=404, ts=1700000001.0 + i)) for i in range(10)]
    stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "retry": 0, "missing_key": 0}
    acks = bridge.process_entries(entries, trained_bundle, {"demo": "k1"}, "http://x/alerts", session=TimeoutSession(), stats=stats)
    assert stats["retry"] == 1
    assert acks == []


def test_restart_replays_pending_events(monkeypatch, trained_bundle):
    pending_entries = [(f"pend-{i}", make_proxy_event(path=f"/scan-{i}", status=404, ts=1700000001.0 + i)) for i in range(10)]
    fake_redis = MagicMock()
    calls = []

    def fake_xreadgroup(group, consumer, streams, count=200, block=2000):
        calls.append(streams)
        if streams.get("security:requests") == "0" and len(calls) == 1:
            return [("security:requests", pending_entries)]
        if streams.get("security:requests") == "0":
            return []
        raise StopIteration("done")

    fake_redis.xreadgroup.side_effect = fake_xreadgroup
    monkeypatch.setenv("REDIS_URL", "redis://nidams_watchman:x@localhost:6379")
    monkeypatch.setattr(bridge.joblib, "load", lambda _p: trained_bundle)
    monkeypatch.setattr(bridge.redis.Redis, "from_url", lambda *a, **kw: fake_redis)
    monkeypatch.setattr(bridge, "load_site_keys", lambda _p: {"demo": "k1"})
    monkeypatch.setattr(bridge.requests, "post", lambda *a, **kw: FakeResp(201))

    with pytest.raises(StopIteration):
        bridge.run_bridge()

    assert calls[0] == {"security:requests": "0"}
    assert calls[1] == {"security:requests": "0"}
    assert calls[2] == {"security:requests": ">"}
    fake_redis.xack.assert_called_once()

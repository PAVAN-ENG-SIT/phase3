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
    stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "quarantined": 0, "retry": 0}
    acks = bridge.process_entries([("bad-1", {"ts": "bad"})], trained_bundle, "wm-secret", "http://x/alerts", session=FakeSession(201), stats=stats)
    assert stats["malformed"] == 1
    assert acks == ["bad-1"]


def test_409_counted_as_success_and_acked(trained_bundle):
    entries = [(f"ok-{i}", make_proxy_event(path=f"/scan-{i}", status=404, ts=1700000001.0 + i)) for i in range(10)]
    stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "quarantined": 0, "retry": 0}
    acks = bridge.process_entries(entries, trained_bundle, "wm-secret", "http://x/alerts", session=FakeSession(409), stats=stats)
    assert stats["ok"] == 1
    assert len(acks) == 10


def test_5xx_keeps_events_pending(trained_bundle):
    entries = [(f"ok-{i}", make_proxy_event(path=f"/scan-{i}", status=404, ts=1700000001.0 + i)) for i in range(10)]
    stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "quarantined": 0, "retry": 0}
    acks = bridge.process_entries(entries, trained_bundle, "wm-secret", "http://x/alerts", session=FakeSession(500), stats=stats)
    assert stats["retry"] == 1
    assert acks == []


def test_422_dropped_and_acked(trained_bundle):
    entries = [(f"ok-{i}", make_proxy_event(path=f"/scan-{i}", status=404, ts=1700000001.0 + i)) for i in range(10)]
    stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "quarantined": 0, "retry": 0}
    acks = bridge.process_entries(entries, trained_bundle, "wm-secret", "http://x/alerts", session=FakeSession(422), stats=stats)
    assert stats["dropped_4xx"] == 1
    assert len(acks) == 10


def test_timeout_keeps_events_pending(trained_bundle):
    class TimeoutSession:
        def post(self, *args, **kwargs):
            raise requests.Timeout("timed out")

    entries = [(f"ok-{i}", make_proxy_event(path=f"/scan-{i}", status=404, ts=1700000001.0 + i)) for i in range(10)]
    stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "quarantined": 0, "retry": 0}
    acks = bridge.process_entries(entries, trained_bundle, "wm-secret", "http://x/alerts", session=TimeoutSession(), stats=stats)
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
    monkeypatch.setenv("WATCHMAN_SERVICE_KEY", "wm-secret")
    monkeypatch.setattr(bridge, "load_model", lambda _p: trained_bundle)
    monkeypatch.setattr(bridge.redis.Redis, "from_url", lambda *a, **kw: fake_redis)
    monkeypatch.setattr(bridge.requests, "post", lambda *a, **kw: FakeResp(201))

    with pytest.raises(StopIteration):
        bridge.run_bridge()

    assert calls[0] == {"security:requests": "0"}
    assert calls[1] == {"security:requests": "0"}
    assert calls[2] == {"security:requests": ">"}
    fake_redis.xack.assert_called_once()


def test_unknown_site_quarantined_and_acked(trained_bundle, capsys):
    class UnknownSiteResp:
        status_code = 422
        text = '{"detail": "Unknown site_id"}'

    class UnknownSiteSession:
        def post(self, *args, **kwargs):
            return UnknownSiteResp()

    quarantined = []
    entries = [(f"unk-{i}", make_proxy_event(site_id="unreg-site", path=f"/scan-{i}", status=404, ts=1700000001.0 + i)) for i in range(10)]
    stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "quarantined": 0, "retry": 0}
    acks = bridge.process_entries(
        entries,
        trained_bundle,
        "wm-secret",
        "http://x/alerts",
        session=UnknownSiteSession(),
        stats=stats,
        quarantine_fn=lambda sid, mid, raw: quarantined.append((sid, mid)),
    )
    assert stats["quarantined"] == 1
    assert len(quarantined) == 10
    assert len(acks) == 10
    out = capsys.readouterr().out
    assert "Unknown site_id=unreg-site" in out


def test_dynamic_site_monitored_without_restart(trained_bundle):
    registered = set()

    class DynamicSession:
        def post(self, _url, json=None, headers=None, timeout=5.0):
            assert headers["X-Watchman-Key"] == "wm-secret"
            if json["site_id"] in registered:
                return FakeResp(201)
            r = FakeResp(422)
            r.text = "Unknown site_id"
            return r

    entries = [(f"dyn-{i}", make_proxy_event(site_id="new-site", path=f"/scan-{i}", status=404, ts=1700000001.0 + i)) for i in range(10)]
    stats1 = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "quarantined": 0, "retry": 0}
    bridge.process_entries(entries, trained_bundle, "wm-secret", "http://x/alerts", session=DynamicSession(), stats=stats1)
    assert stats1["quarantined"] == 1

    # Register site dynamically without restarting watchman
    registered.add("new-site")
    stats2 = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "quarantined": 0, "retry": 0}
    bridge.process_entries(entries, trained_bundle, "wm-secret", "http://x/alerts", session=DynamicSession(), stats=stats2)
    assert stats2["ok"] == 1


def test_missing_model_fallback_produces_rules_alerts(tmp_path):
    assert detect.load_model(str(tmp_path / "missing.joblib")) is None

    # Brute force
    bf = [bridge.map_proxy_event(make_proxy_event(path="/login", method="POST", status=401, ts=1700000001.0 + i))[1] for i in range(6)]
    bf_alerts = detect.detect(bf, None, site_id="demo", owner="demo")
    assert len(bf_alerts) == 1
    assert bf_alerts[0]["threat_type"] == "brute_force"
    assert bf_alerts[0]["detected_by"] == "rules"
    assert bf_alerts[0]["ml_status"] == "unavailable"

    # Path scan
    sc = [bridge.map_proxy_event(make_proxy_event(path=f"/p{i}", status=404, ts=1700000001.0 + i))[1] for i in range(8)]
    sc_alerts = detect.detect(sc, None, site_id="demo", owner="demo")
    assert len(sc_alerts) == 1
    assert sc_alerts[0]["threat_type"] == "path_scan"
    assert sc_alerts[0]["detected_by"] == "rules"
    assert sc_alerts[0]["ml_status"] == "unavailable"

    # Injection
    inj = [
        {"ts": 1700000001.0, "ip": "203.0.113.5", "method": "GET", "path": "/search", "query": "q=' OR '1'='1", "status": 200, "bytes": 100, "resp_ms": 5.0},
        {"ts": 1700000002.0, "ip": "203.0.113.5", "method": "GET", "path": "/search", "query": "q=<script>alert(1)</script>", "status": 200, "bytes": 100, "resp_ms": 5.0},
    ]
    inj_alerts = detect.detect(inj, None, site_id="demo", owner="demo")
    assert len(inj_alerts) == 1
    assert inj_alerts[0]["threat_type"] == "injection"
    assert inj_alerts[0]["detected_by"] == "rules"
    assert inj_alerts[0]["ml_status"] == "unavailable"


def test_corrupt_model_does_not_crash(tmp_path):
    bad_file = tmp_path / "corrupt.joblib"
    bad_file.write_text("not-a-valid-joblib-file", encoding="utf-8")
    assert detect.load_model(str(bad_file)) is None


def test_rule_alert_not_removed_when_ml_finds_nothing(monkeypatch, trained_bundle):
    monkeypatch.setattr(detect, "ml_score", lambda _b, _x: [0.0])
    sc = [bridge.map_proxy_event(make_proxy_event(path=f"/p{i}", status=404, ts=1700000001.0 + i))[1] for i in range(8)]
    alerts = detect.detect(sc, trained_bundle, site_id="demo", owner="demo")
    assert len(alerts) == 1
    assert alerts[0]["threat_type"] == "path_scan"
    assert alerts[0]["detected_by"] == "rules"


def test_ml_circuit_breaker_opens_after_5_errors_and_retries(monkeypatch, trained_bundle):
    calls = 0

    def failing_ml(_b, _x):
        nonlocal calls
        calls += 1
        raise RuntimeError("ml error")

    monkeypatch.setattr(detect, "ml_score", failing_ml)
    breaker = detect.MLCircuitBreaker(max_failures=5, cooldown_seconds=300.0)
    sc = [bridge.map_proxy_event(make_proxy_event(path=f"/p{i}", status=404, ts=1700000001.0 + i))[1] for i in range(8)]

    for _ in range(7):
        alerts = detect.detect(sc, trained_bundle, site_id="demo", owner="demo", breaker=breaker)
        assert len(alerts) == 1
        assert alerts[0]["ml_status"] == "unavailable"

    assert calls == 5  # 6th and 7th calls skipped by open circuit breaker


def test_circuit_breaker_retries_after_5_minutes(monkeypatch, trained_bundle):
    now = [1000.0]
    monkeypatch.setattr(detect.time, "monotonic", lambda: now[0])

    calls = 0

    def flaky_ml(_b, _x):
        nonlocal calls
        calls += 1
        if calls <= 5:
            raise RuntimeError("ml down")
        return [0.1]

    monkeypatch.setattr(detect, "ml_score", flaky_ml)
    breaker = detect.MLCircuitBreaker(max_failures=5, cooldown_seconds=300.0)
    sc = [bridge.map_proxy_event(make_proxy_event(path=f"/p{i}", status=404, ts=1700000001.0 + i))[1] for i in range(8)]

    for _ in range(5):
        detect.detect(sc, trained_bundle, site_id="demo", owner="demo", breaker=breaker)
    assert breaker.is_open(now[0]) is True

    # During 5-minute cooldown, ML is skipped
    detect.detect(sc, trained_bundle, site_id="demo", owner="demo", breaker=breaker)
    assert calls == 5

    # After 300s, circuit closes and ML is retried
    now[0] += 301.0
    alerts = detect.detect(sc, trained_bundle, site_id="demo", owner="demo", breaker=breaker)
    assert calls == 6
    assert alerts[0]["ml_status"] == "ok"


def test_heartbeat_sent_every_15_seconds(monkeypatch):
    sent = []
    now = [0.0]

    class FakeSession:
        def post(self, url, json=None, timeout=3.0):
            sent.append((url, json))
            return FakeResp(200)

    for t in (0.0, 5.0, 15.0, 30.0):
        now[0] = t
        if t == 0.0 or t - 0.0 >= 15.0:
            bridge.send_heartbeat("http://127.0.0.1:8000/watchman/heartbeat", "watchman-1", "rules_only", session=FakeSession())

    assert len(sent) == 3
    assert sent[0][1] == {"consumer": "watchman-1", "mode": "rules_only"}

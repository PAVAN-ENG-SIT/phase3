import sys
from pathlib import Path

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


def test_map_proxy_event():
    mapped = bridge.map_proxy_event(make_proxy_event(query_length=4))
    assert mapped is not None
    site_id, rec = mapped
    assert site_id == "demo"
    assert rec["status"] == 200
    assert rec["resp_ms"] == 12.5
    assert len(rec["query"]) == 4

    assert bridge.map_proxy_event({"ts": "not-a-float"}) is None


def test_rule_and_ml_alerts_and_scores_in_range(trained_bundle):
    records = [
        bridge.map_proxy_event(make_proxy_event(path=f"/p{i}", status=404, ts=1700000001.0 + i))[1]
        for i in range(10)
    ]
    alerts = detect.detect(records, trained_bundle, site_id="demo", owner="demo")
    assert len(alerts) == 1
    assert alerts[0]["threat_type"] == "path_scan"
    assert 0.0 <= alerts[0]["anomaly_score"] <= 1.0


def test_malformed_and_http_outcomes(trained_bundle):
    entries = [("bad-1", {"ts": "bad"})]
    for i in range(10):
        entries.append((f"ok-{i}", make_proxy_event(path=f"/scan-{i}", status=404, ts=1700000001.0 + i)))

    class FakeResp:
        def __init__(self, code):
            self.status_code = code
            self.text = "detail"

    class FakeSession:
        def __init__(self, code):
            self.code = code
        def post(self, *args, **kwargs):
            return FakeResp(self.code)

    # 409 -> success and acked
    stats_409 = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "retry": 0, "missing_key": 0}
    acks = bridge.process_entries(entries, trained_bundle, {"demo": "k1"}, "http://x/alerts", session=FakeSession(409), stats=stats_409)
    assert stats_409["malformed"] == 1
    assert stats_409["ok"] == 1
    assert len(acks) == len(entries)

    # 422 -> dropped, logged, and acked
    stats_422 = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "retry": 0, "missing_key": 0}
    acks_422 = bridge.process_entries(entries, trained_bundle, {"demo": "k1"}, "http://x/alerts", session=FakeSession(422), stats=stats_422)
    assert stats_422["dropped_4xx"] == 1
    assert len(acks_422) == len(entries)

    # 5xx -> stays pending (not acked)
    stats_500 = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "retry": 0, "missing_key": 0}
    acks_500 = bridge.process_entries(entries, trained_bundle, {"demo": "k1"}, "http://x/alerts", session=FakeSession(500), stats=stats_500)
    assert stats_500["retry"] == 1
    assert acks_500 == ["bad-1"]  # only malformed is acked; valid events stay pending

    # Timeout -> stays pending
    class TimeoutSession:
        def post(self, *args, **kwargs):
            raise requests.Timeout("timed out")

    stats_to = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "retry": 0, "missing_key": 0}
    acks_to = bridge.process_entries(entries, trained_bundle, {"demo": "k1"}, "http://x/alerts", session=TimeoutSession(), stats=stats_to)
    assert stats_to["retry"] == 1
    assert acks_to == ["bad-1"]

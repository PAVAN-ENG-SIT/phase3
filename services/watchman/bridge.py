"""Redis Streams to Detector API bridge for Watchman."""
import json
import os
import time
from pathlib import Path

import joblib
import redis
import requests

from detect import MLCircuitBreaker, WINDOW, detect, load_model

REQUIRED_FIELDS = ("ts", "site_id", "ip", "method", "path", "status", "bytes", "duration_ms")


def map_proxy_event(raw: dict) -> tuple[str, dict] | None:
    """Map edge-proxy Redis stream fields to detect.py's expected record format."""
    if not isinstance(raw, dict):
        return None
    for field in REQUIRED_FIELDS:
        if field not in raw or raw[field] in (None, ""):
            return None
    try:
        ts = float(raw["ts"])
        status = int(raw["status"])
        nbytes = int(raw["bytes"])
        resp_ms = float(raw["duration_ms"])
        q_len = int(raw.get("query_length", 0) or 0)
    except (TypeError, ValueError):
        return None

    site_id = str(raw["site_id"]).strip()
    if not site_id:
        return None

    query_val = raw.get("query")
    if query_val is None:
        query_val = "x" * min(q_len, 256) if q_len > 0 else ""

    return site_id, {
        "ts": ts,
        "ip": str(raw["ip"]),
        "method": str(raw["method"]).upper(),
        "path": str(raw["path"]),
        "query": str(query_val),
        "status": status,
        "bytes": nbytes,
        "resp_ms": resp_ms,
    }


def load_site_keys(path: str) -> dict[str, str]:
    p = Path(path)
    if not p.exists():
        return {}
    return json.loads(p.read_text(encoding="utf-8"))


def post_alert(api_url: str, site_key: str, alert: dict, session=requests, timeout: float = 5.0) -> str:
    """Return 'ok', 'drop', or 'retry' based on HTTP status."""
    try:
        resp = session.post(
            api_url,
            json=alert,
            headers={"X-Site-Key": site_key},
            timeout=timeout,
        )
    except requests.RequestException as exc:
        print(f"[watchman] POST error (will retry): {type(exc).__name__}: {exc}")
        return "retry"

    if resp.status_code in (201, 409):
        return "ok"
    if 400 <= resp.status_code < 500:
        print(f"[watchman] Dropping alert {alert.get('alert_id')} due to HTTP {resp.status_code}: {resp.text[:200]}")
        return "drop"
    print(f"[watchman] Server error HTTP {resp.status_code} (will retry)")
    return "retry"


def process_entries(
    entries: list[tuple[str, dict]],
    bundle: dict | None,
    site_keys: dict[str, str],
    api_url: str,
    window: int = WINDOW,
    session=requests,
    stats: dict | None = None,
    breaker: MLCircuitBreaker | None = None,
) -> list[str]:
    """Score a batch of (msg_id, raw_fields) grouped by (site_id, ip, 60s window). Returns msg_ids to XACK."""
    if stats is None:
        stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "retry": 0, "missing_key": 0}

    ack_ids: list[str] = []
    buckets: dict[tuple[str, int], list[tuple[str, dict]]] = {}

    for msg_id, raw in entries:
        mapped = map_proxy_event(raw)
        if mapped is None:
            stats["malformed"] += 1
            ack_ids.append(msg_id)
            continue
        site_id, rec = mapped
        w = int(rec["ts"] // window)
        buckets.setdefault((site_id, w), []).append((msg_id, rec))

    for (site_id, _w), items in buckets.items():
        msg_ids = [m for m, _ in items]
        records = [r for _, r in items]
        alerts = detect(records, bundle, site_id=site_id, owner=site_id, breaker=breaker)
        if not alerts:
            ack_ids.extend(msg_ids)
            continue

        site_key = site_keys.get(site_id)
        if not site_key:
            print(f"[watchman] Missing site key for site_id={site_id}; dropping {len(alerts)} alerts")
            stats["missing_key"] += len(alerts)
            ack_ids.extend(msg_ids)
            continue

        should_retry = False
        for al in alerts:
            outcome = post_alert(api_url, site_key, al, session=session)
            if outcome == "ok":
                stats["ok"] += 1
            elif outcome == "drop":
                stats["dropped_4xx"] += 1
            else:
                stats["retry"] += 1
                should_retry = True
                break

        if not should_retry:
            ack_ids.extend(msg_ids)

    return ack_ids


def ensure_group(r: redis.Redis, stream: str, group: str):
    try:
        r.xgroup_create(stream, group, id="0", mkstream=True)
    except redis.ResponseError as exc:
        if "BUSYGROUP" not in str(exc):
            raise


def send_heartbeat(heartbeat_url: str, consumer: str, mode: str, session=requests):
    try:
        session.post(
            heartbeat_url,
            json={"consumer": consumer, "mode": mode},
            timeout=3.0,
        )
    except requests.RequestException:
        pass


def run_bridge():
    redis_url = os.environ["REDIS_URL"]
    stream = os.getenv("REDIS_STREAM", "security:requests")
    group = os.getenv("REDIS_GROUP", "watchman-group")
    consumer = os.getenv("REDIS_CONSUMER", "watchman-1")
    api_url = os.getenv("DETECTOR_API_URL", "http://127.0.0.1:8000/alerts")
    heartbeat_url = os.getenv("DETECTOR_HEARTBEAT_URL", api_url.rsplit("/", 1)[0] + "/watchman/heartbeat")
    site_keys_file = os.getenv("SITE_KEYS_FILE", "./site_keys.json")
    model_path = os.getenv("MODEL_PATH", "models/model.joblib")
    window = int(os.getenv("WATCHMAN_WINDOW_SECONDS", str(WINDOW)))

    bundle = load_model(model_path)
    breaker = MLCircuitBreaker(max_failures=5, cooldown_seconds=300.0)
    r = redis.Redis.from_url(redis_url, decode_responses=True)
    ensure_group(r, stream, group)

    read_id = "0"  # Replay pending events first on startup
    backoff = 1.0
    last_heartbeat = 0.0
    mode = "rules_only" if bundle is None else "hybrid"
    print(f"[watchman] Connected to {stream} as {group}/{consumer}, mode={mode}, api={api_url}")

    while True:
        now = time.monotonic()
        mode = "rules_only" if (bundle is None or breaker.is_open(now)) else "hybrid"
        if now - last_heartbeat >= 15.0:
            send_heartbeat(heartbeat_url, consumer, mode)
            last_heartbeat = now

        try:
            resp = r.xreadgroup(group, consumer, {stream: read_id}, count=200, block=2000)
        except (redis.exceptions.ConnectionError, redis.exceptions.TimeoutError) as exc:
            print(f"[watchman] Redis connection interrupted; retrying in {backoff:.1f}s")
            time.sleep(backoff)
            backoff = min(backoff * 2, 30.0)
            continue
        if not resp:
            if read_id == "0":
                read_id = ">"
            continue

        entries = resp[0][1]
        if not entries:
            if read_id == "0":
                read_id = ">"
            continue

        site_keys = load_site_keys(site_keys_file)
        stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "retry": 0, "missing_key": 0}
        ack_ids = process_entries(entries, bundle, site_keys, api_url, window=window, stats=stats, breaker=breaker)
        if ack_ids:
            r.xack(stream, group, *ack_ids)

        if stats["retry"] > 0:
            time.sleep(backoff)
            backoff = min(backoff * 2, 30.0)
        else:
            backoff = 1.0


if __name__ == "__main__":
    run_bridge()

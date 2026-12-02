"""Redis Streams to Detector API bridge for Watchman (Option B service key)."""
import os
import time

import redis
import requests

from detect import MLCircuitBreaker, WINDOW, detect, load_model

REQUIRED_FIELDS = ("ts", "site_id", "ip", "method", "path", "status", "bytes", "duration_ms")
QUARANTINE_STREAM = "security:unregistered"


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


def post_alert(api_url: str, service_key: str, alert: dict, session=requests, timeout: float = 5.0) -> str:
    """Return 'ok', 'unknown_site', 'drop', or 'retry' based on HTTP status."""
    try:
        resp = session.post(
            api_url,
            json=alert,
            headers={"X-Watchman-Key": service_key},
            timeout=timeout,
        )
    except requests.RequestException as exc:
        print(f"[watchman] POST error (will retry): {type(exc).__name__}: {exc}")
        return "retry"

    if resp.status_code in (201, 409):
        return "ok"
    if resp.status_code == 422 and "Unknown site_id" in resp.text:
        return "unknown_site"
    if 400 <= resp.status_code < 500:
        print(f"[watchman] Dropping alert {alert.get('alert_id')} due to HTTP {resp.status_code}: {resp.text[:200]}")
        return "drop"
    print(f"[watchman] Server error HTTP {resp.status_code} (will retry)")
    return "retry"


def process_entries(
    entries: list[tuple[str, dict]],
    bundle: dict | None,
    service_key: str,
    api_url: str,
    window: int = WINDOW,
    session=requests,
    stats: dict | None = None,
    breaker: MLCircuitBreaker | None = None,
    quarantine_fn=None,
) -> list[str]:
    """Score a batch of (msg_id, raw_fields) grouped by (site_id, ip, 60s window). Returns msg_ids to XACK."""
    if stats is None:
        stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "quarantined": 0, "retry": 0}

    ack_ids: list[str] = []
    buckets: dict[tuple[str, int], list[tuple[str, dict, dict]]] = {}

    for msg_id, raw in entries:
        mapped = map_proxy_event(raw)
        if mapped is None:
            stats["malformed"] += 1
            ack_ids.append(msg_id)
            continue
        site_id, rec = mapped
        w = int(rec["ts"] // window)
        buckets.setdefault((site_id, w), []).append((msg_id, rec, raw))

    for (site_id, _w), items in buckets.items():
        msg_ids = [m for m, _, _ in items]
        records = [r for _, r, _ in items]
        raw_items = [(m, raw) for m, _, raw in items]
        alerts = detect(records, bundle, site_id=site_id, owner=site_id, breaker=breaker)
        if not alerts:
            ack_ids.extend(msg_ids)
            continue

        should_retry = False
        quarantined = False
        for al in alerts:
            outcome = post_alert(api_url, service_key, al, session=session)
            if outcome == "ok":
                stats["ok"] += 1
            elif outcome == "unknown_site":
                stats["quarantined"] += 1
                quarantined = True
                for mid, raw_fields in raw_items:
                    print(f"[watchman] Unknown site_id={site_id} stream_id={mid}; quarantining to {QUARANTINE_STREAM}")
                    if quarantine_fn is not None:
                        quarantine_fn(site_id, mid, raw_fields)
                break
            elif outcome == "drop":
                stats["dropped_4xx"] += 1
            else:
                stats["retry"] += 1
                should_retry = True
                break

        if not should_retry or quarantined:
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
    service_key = os.environ["WATCHMAN_SERVICE_KEY"]
    stream = os.getenv("REDIS_STREAM", "security:requests")
    group = os.getenv("REDIS_GROUP", "watchman-group")
    consumer = os.getenv("REDIS_CONSUMER", "watchman-1")
    api_url = os.getenv("DETECTOR_API_URL", "http://127.0.0.1:8000/alerts")
    heartbeat_url = os.getenv("DETECTOR_HEARTBEAT_URL", api_url.rsplit("/", 1)[0] + "/watchman/heartbeat")
    model_path = os.getenv("MODEL_PATH", "models/model.joblib")
    window = int(os.getenv("WATCHMAN_WINDOW_SECONDS", str(WINDOW)))

    bundle = load_model(model_path)
    breaker = MLCircuitBreaker(max_failures=5, cooldown_seconds=300.0)
    r = redis.Redis.from_url(redis_url, decode_responses=True)
    ensure_group(r, stream, group)

    def quarantine(site_id: str, msg_id: str, raw_fields: dict):
        payload = {str(k): str(v) for k, v in raw_fields.items()}
        payload["quarantined_site_id"] = site_id
        payload["source_stream_id"] = msg_id
        r.xadd(QUARANTINE_STREAM, payload, maxlen=10000, approximate=True)

    read_id = "0"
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

        resp = r.xreadgroup(group, consumer, {stream: read_id}, count=200, block=2000)
        if not resp:
            if read_id == "0":
                read_id = ">"
            continue

        entries = resp[0][1]
        if not entries:
            if read_id == "0":
                read_id = ">"
            continue

        stats = {"malformed": 0, "ok": 0, "dropped_4xx": 0, "quarantined": 0, "retry": 0}
        ack_ids = process_entries(
            entries,
            bundle,
            service_key,
            api_url,
            window=window,
            stats=stats,
            breaker=breaker,
            quarantine_fn=quarantine,
        )
        if ack_ids:
            r.xack(stream, group, *ack_ids)

        if stats["retry"] > 0:
            time.sleep(backoff)
            backoff = min(backoff * 2, 30.0)
        else:
            backoff = 1.0


if __name__ == "__main__":
    run_bridge()

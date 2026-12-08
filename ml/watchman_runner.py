"""
watchman_runner.py - tails the gateway/victim log, runs detect() every few seconds,
prints alerts, appends them to alerts.jsonl and (optionally) POSTs them to the backend.

Example:
    python watchman_runner.py --log ../victim/access_log.jsonl --model model.joblib \
           --api http://127.0.0.1:8000/alerts --site shop1 --owner owner1
Leave out --api to only print / save alerts.
"""
import argparse
import json
import os
import threading
import time

import joblib
import requests

from detect import detect, WINDOW

_flush_lock = threading.Lock()


def _append_jsonl(path: str, record: dict) -> None:
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(record) + "\n")
        f.flush()
        os.fsync(f.fileno())


def _write_atomic_jsonl(path: str, records: list[dict]) -> None:
    tmp_path = f"{path}.tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        for rec in records:
            f.write(json.dumps(rec) + "\n")
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp_path, path)


def _flush_pending(pending_path: str, api_url: str) -> None:
    if not api_url or not os.path.exists(pending_path):
        return
    with _flush_lock:
        if not os.path.exists(pending_path):
            return
        with open(pending_path, "r", encoding="utf-8") as f:
            lines = [ln.strip() for ln in f if ln.strip()]
        if not lines:
            return

        pending = []
        for ln in lines:
            try:
                pending.append(json.loads(ln))
            except json.JSONDecodeError:
                continue

        remaining = []
        failed = False
        for idx, al in enumerate(pending):
            if failed:
                remaining.append(al)
                continue
            try:
                resp = requests.post(api_url, json=al, timeout=3)
                # 2xx = created/accepted; 409 = alert_id already persisted in PostgreSQL
                if (200 <= resp.status_code < 300) or resp.status_code == 409:
                    continue
                print(f"  (backend returned HTTP {resp.status_code}; keeping alert queued)")
                failed = True
                remaining.append(al)
            except requests.RequestException as e:
                print("  (could not reach backend:", type(e).__name__, "; keeping alert queued)")
                failed = True
                remaining.append(al)

        if len(remaining) != len(pending):
            _write_atomic_jsonl(pending_path, remaining)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--log", default="../victim/access_log.jsonl")
    ap.add_argument("--model", default="model.joblib")
    ap.add_argument("--api", default="", help="backend URL for POST /alerts (optional)")
    ap.add_argument("--out", default="alerts.jsonl")
    ap.add_argument("--site", default="shop1")
    ap.add_argument("--owner", default="owner1")
    ap.add_argument("--interval", type=float, default=3.0, help="seconds between checks")
    ap.add_argument("--window", type=float, default=WINDOW)
    ap.add_argument("--cooldown", type=float, default=300,
                    help="seconds before the same ip+threat can alert again (default 5 min)")
    a = ap.parse_args()

    bundle = joblib.load(a.model)
    pending_path = f"{a.out}.pending.jsonl"
    buf, pos, last_inode, head_bytes, last_alert = [], 0, None, b"", {}
    print(f"watching {a.log} | window={a.window}s | api={a.api or 'none'}")
    while True:
        # ---- flush any previously queued alerts first
        if a.api:
            _flush_pending(pending_path, a.api)

        # ---- read only the NEW complete lines (handling truncation, rotation, and inode reuse)
        try:
            st = os.stat(a.log)
            if (last_inode is not None and st.st_ino != last_inode) or st.st_size < pos:
                pos = 0
                head_bytes = b""
            elif pos > 0 and head_bytes:
                with open(a.log, "rb") as f:
                    current_head = f.read(len(head_bytes))
                if current_head != head_bytes:
                    pos = 0
                    head_bytes = b""

            with open(a.log, "rb") as f:
                f.seek(pos)
                chunk = f.read()
            if pos == 0 and chunk:
                head_bytes = chunk[:256]
            last_inode = st.st_ino

            cut = chunk.rfind(b"\n") + 1
            for line in chunk[:cut].decode(errors="replace").splitlines():
                try:
                    rec = json.loads(line)
                    if isinstance(rec, dict) and "ts" in rec and "ip" in rec:
                        buf.append(rec)
                except json.JSONDecodeError:
                    pass
            pos += cut
        except FileNotFoundError:
            pos = 0
            last_inode = None
            head_bytes = b""

        now = time.time()
        buf = [r for r in buf if isinstance(r.get("ts"), (int, float)) and r["ts"] >= now - a.window]

        # ---- detect + de-duplicate (same ip+threat only once per --cooldown seconds)
        for al in detect(buf, bundle, a.site, a.owner):
            key = (al["src_ip"], al["threat_type"])
            if now - last_alert.get(key, 0) < a.cooldown:
                continue
            last_alert[key] = now
            print(f"[ALERT] {al['severity']:<8} {al['threat_type']:<13} ip={al['src_ip']:<16} "
                  f"by={al['detected_by']:<6} score={al['anomaly_score']}")
            _append_jsonl(a.out, al)
            if a.api:
                _append_jsonl(pending_path, al)
                _flush_pending(pending_path, a.api)
        time.sleep(a.interval)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nstopped")

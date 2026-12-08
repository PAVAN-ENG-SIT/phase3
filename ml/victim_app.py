"""
Small victim web app for generating NIDS training logs.
Every request is written as one JSON line to access_log.jsonl.

Run:  python victim_app.py   (listens on 127.0.0.1:5000)
"""
import json
import os
import time
import threading
from flask import Flask, request, jsonify, g

app = Flask(__name__)
LOG_FILE = os.getenv("LOG_FILE", "access_log.jsonl")
_lock = threading.Lock()

USERS = {"alice": "alice123", "bob": "bobpass", "carol": "carol@789", "admin": "Adm1n!secure"}
PRODUCTS = [{"id": i, "name": f"Gold item {i}", "price": 1000 + i * 50} for i in range(1, 51)]


@app.before_request
def _start():
    g.t0 = time.time()


@app.after_request
def _log(resp):
    rec = {
        "ts": round(time.time(), 4),
        "ip": request.headers.get("X-Sim-IP", request.remote_addr),  # simulated client IP
        "method": request.method,
        "path": request.path,
        "query": request.query_string.decode(errors="replace"),
        "status": resp.status_code,
        "bytes": resp.calculate_content_length() or 0,
        "resp_ms": round((time.time() - g.t0) * 1000, 2),
        "user_agent": request.headers.get("User-Agent", ""),
        "login_user": request.headers.get("X-Sim-LoginUser", ""),
        # ground truth for supervised training ONLY - never use as a model feature
        "label": request.headers.get("X-Sim-Label", "unknown"),
    }
    with _lock, open(LOG_FILE, "a") as f:
        f.write(json.dumps(rec) + "\n")
    return resp


@app.get("/")
def home():
    return jsonify(msg="welcome", products="/products")


@app.get("/products")
def products():
    return jsonify(PRODUCTS[:20])


@app.get("/product/<int:pid>")
def product(pid):
    for p in PRODUCTS:
        if p["id"] == pid:
            return jsonify(p)
    return jsonify(error="not found"), 404


@app.get("/search")
def search():
    q = request.args.get("q", "").lower()
    return jsonify([p for p in PRODUCTS if q in p["name"].lower()][:10])


@app.post("/login")
def login():
    data = request.get_json(silent=True) or {}
    u, p = data.get("username", ""), data.get("password", "")
    if USERS.get(u) == p:
        return jsonify(token="tok-" + u)
    return jsonify(error="invalid credentials"), 401


@app.get("/admin")
def admin():
    if request.headers.get("Authorization") == "Bearer tok-admin":
        return jsonify(msg="admin panel")
    return jsonify(error="forbidden"), 403


@app.get("/api/orders")
def orders():
    return jsonify([{"order": i, "total": 500 * i} for i in range(1, 6)])


if __name__ == "__main__":
    host = os.getenv("HOST", "127.0.0.1")
    port = int(os.getenv("PORT", "5000"))
    app.run(host=host, port=port, threaded=True)

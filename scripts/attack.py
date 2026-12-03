"""Small local-only (127.0.0.1) attack traffic generator for E2E verification."""
import argparse
import requests

SCAN_PATHS = [
    "/admin", "/.env", "/config", "/backup.zip", "/wp-login.php",
    "/phpmyadmin", "/.git/config", "/server-status", "/debug", "/db.sql",
]
INJECTIONS = [
    "' OR '1'='1",
    "1; DROP TABLE users--",
    "<script>alert(1)</script>",
    "../../etc/passwd",
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:8081")
    ap.add_argument("--host", default="demo.localhost:8081")
    args = ap.parse_args()

    s = requests.Session()
    headers = {"Host": args.host}

    # 1. Brute-force /login attempts
    for i in range(8):
        s.post(f"{args.base}/login", headers=headers, json={"username": "admin", "password": f"bad{i}"}, timeout=5)

    # 2. Path scan
    for p in SCAN_PATHS:
        s.get(f"{args.base}{p}", headers=headers, timeout=5)

    # 3. Injection queries
    for q in INJECTIONS:
        s.get(f"{args.base}/search", headers=headers, params={"q": q}, timeout=5)

    print("Attack sequence sent.")


if __name__ == "__main__":
    main()

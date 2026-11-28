"""CLI helper to provision owners, sites, and site API keys."""
import argparse
import hashlib
import json
import secrets
from pathlib import Path

from database import SessionLocal
from models import Owner, Site, SiteKey


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--owner-id", required=True)
    ap.add_argument("--owner-name", default="Demo Owner")
    ap.add_argument("--site-id", required=True)
    ap.add_argument("--site-name", default="Demo Site")
    ap.add_argument("--out-keys-file", help="Optional JSON file to write {site_id: raw_key}")
    args = ap.parse_args()

    raw_key = secrets.token_urlsafe(32)
    key_hash = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()

    with SessionLocal() as db:
        if db.get(Owner, args.owner_id) is None:
            db.add(Owner(owner_id=args.owner_id, name=args.owner_name))
        if db.get(Site, args.site_id) is None:
            db.add(Site(site_id=args.site_id, name=args.site_name, owner_id=args.owner_id))
        db.add(SiteKey(site_id=args.site_id, key_hash=key_hash))
        db.commit()

    if args.out_keys_file:
        p = Path(args.out_keys_file)
        existing = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}
        existing[args.site_id] = raw_key
        p.write_text(json.dumps(existing, indent=2), encoding="utf-8")
        print(f"Provisioned site={args.site_id} and updated {args.out_keys_file}")
    else:
        print(f"Provisioned site={args.site_id}")


if __name__ == "__main__":
    main()

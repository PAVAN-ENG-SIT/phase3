import hashlib
import hmac
import os
from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
import redis
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from database import get_db, test_database_connection
from models import Alert, Owner, Site, SiteKey
from schemas import AlertCreate, AlertResponse

MAX_BODY_BYTES = 1024 * 1024  # 1 MB


def get_cors_origins() -> list[str]:
    raw = os.getenv("CORS_ORIGINS", "")
    return [o.strip() for o in raw.split(",") if o.strip()]


app = FastAPI(
    title="NIDAMS API",
    description="Network Intrusion Detection and Monitoring System",
    version="1.2.0",
)

cors_origins = get_cors_origins()
if cors_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )


@app.middleware("http")
async def limit_request_body(request: Request, call_next):
    content_length = request.headers.get("content-length")
    if content_length:
        try:
            if int(content_length) > MAX_BODY_BYTES:
                return JSONResponse(
                    status_code=413,
                    content={"detail": "Request body exceeds 1 MB limit"},
                )
        except ValueError:
            return JSONResponse(status_code=400, content={"detail": "Invalid Content-Length"})
    body = await request.body()
    if len(body) > MAX_BODY_BYTES:
        return JSONResponse(
            status_code=413,
            content={"detail": "Request body exceeds 1 MB limit"},
        )
    return await call_next(request)


@app.on_event("startup")
def startup():
    test_database_connection()


def require_dashboard_key(
    x_dashboard_key: str | None = Header(default=None, alias="X-Dashboard-Key"),
):
    expected = os.getenv("DASHBOARD_API_KEY", "")
    if not expected:
        raise HTTPException(
            status_code=503,
            detail="Dashboard API key is not configured",
        )
    if not x_dashboard_key or not hmac.compare_digest(x_dashboard_key, expected):
        raise HTTPException(status_code=401, detail="Invalid or missing dashboard key")


def require_watchman_or_site_key(
    x_watchman_key: str | None = Header(default=None, alias="X-Watchman-Key"),
    x_site_key: str | None = Header(default=None, alias="X-Site-Key"),
    db: Session = Depends(get_db),
) -> str | None:
    """Authenticate watchman via WATCHMAN_SERVICE_KEY (Option B), or deprecated X-Site-Key."""
    if x_site_key and not x_watchman_key:
        key_hash = hashlib.sha256(x_site_key.encode("utf-8")).hexdigest()
        record = db.scalar(select(SiteKey).where(SiteKey.key_hash == key_hash))
        if record is None or record.revoked_at is not None:
            raise HTTPException(status_code=401, detail="Invalid or revoked site key")
        return record.site_id

    expected = os.environ.get("WATCHMAN_SERVICE_KEY", "")
    if not expected:
        raise HTTPException(status_code=503, detail="WATCHMAN_SERVICE_KEY is not configured")
    if not x_watchman_key or not hmac.compare_digest(x_watchman_key, expected):
        raise HTTPException(status_code=401, detail="Invalid or missing X-Watchman-Key")
    return None


def require_internal_key(
    x_internal_key: str | None = Header(default=None, alias="X-Internal-Key"),
):
    expected = os.environ.get("INTERNAL_API_KEY", "")
    if not expected:
        raise HTTPException(status_code=503, detail="INTERNAL_API_KEY is not configured")
    if not x_internal_key or not hmac.compare_digest(x_internal_key, expected):
        raise HTTPException(status_code=401, detail="Invalid or missing X-Internal-Key")


@app.get("/")
def root():
    return {"message": "Welcome to NIDAMS API", "docs": "/docs"}


@app.get("/health")
def health(db: Session = Depends(get_db)):
    db.execute(select(1))
    return {"status": "healthy", "database": "connected"}


def create_alert_record(payload: AlertCreate, db: Session) -> Alert:
    site = db.get(Site, payload.site_id)
    if site is None or not site.active:
        raise HTTPException(status_code=422, detail="Unknown site_id")

    existing = db.get(Alert, payload.alert_id)
    if existing is not None:
        raise HTTPException(
            status_code=409,
            detail="An alert with this alert_id already exists",
        )

    data = payload.model_dump()
    allowed_columns = set(Alert.__table__.columns.keys())
    data = {k: v for k, v in data.items() if k in allowed_columns}

    alert = Alert(**data)
    db.add(alert)
    try:
        db.commit()
        db.refresh(alert)
    except Exception:
        db.rollback()
        raise
    return alert


@app.post("/alerts", response_model=AlertResponse, status_code=201)
@app.post(
    "/api/alerts",
    response_model=AlertResponse,
    status_code=201,
    include_in_schema=False,
)
def create_alert(
    payload: AlertCreate,
    bound_site_id: str | None = Depends(require_watchman_or_site_key),
    db: Session = Depends(get_db),
):
    if bound_site_id is not None and payload.site_id != bound_site_id:
        raise HTTPException(status_code=401, detail="Site key does not match site_id")
    return create_alert_record(payload, db)


@app.put("/internal/owners/{owner_id}", dependencies=[Depends(require_internal_key)])
def upsert_internal_owner(owner_id: str, payload: dict | None = None, db: Session = Depends(get_db)):
    existing = db.get(Owner, owner_id)
    if existing is not None:
        return {"owner_id": existing.owner_id, "status": "exists"}
    name = (payload or {}).get("name") or owner_id
    email = (payload or {}).get("email")
    owner = Owner(owner_id=owner_id, name=str(name)[:100], email=email)
    db.add(owner)
    db.commit()
    return {"owner_id": owner.owner_id, "status": "created"}


@app.put("/internal/sites/{site_id}", dependencies=[Depends(require_internal_key)])
def upsert_internal_site(site_id: str, payload: dict | None = None, db: Session = Depends(get_db)):
    existing = db.get(Site, site_id)
    if existing is not None:
        return {"site_id": existing.site_id, "owner_id": existing.owner_id, "status": "exists"}
    data = payload or {}
    owner_id = data.get("owner_id")
    if owner_id and db.get(Owner, owner_id) is None:
        db.add(Owner(owner_id=owner_id, name=str(owner_id)[:100]))
    site = Site(
        site_id=site_id,
        name=str(data.get("name") or site_id)[:150],
        owner_id=owner_id,
        active=True,
    )
    db.add(site)
    db.commit()
    return {"site_id": site.site_id, "owner_id": site.owner_id, "status": "created"}


@app.delete("/internal/sites/{site_id}", dependencies=[Depends(require_internal_key)])
def delete_internal_site(site_id: str, db: Session = Depends(get_db)):
    site = db.get(Site, site_id)
    if site is None:
        return {"site_id": site_id, "status": "not_found"}
    alert_count = db.scalar(select(func.count()).select_from(Alert).where(Alert.site_id == site_id)) or 0
    if alert_count == 0:
        db.query(SiteKey).filter(SiteKey.site_id == site_id).delete()
        db.delete(site)
        db.commit()
        return {"site_id": site_id, "status": "deleted"}
    site.active = False
    db.commit()
    return {"site_id": site_id, "status": "deactivated"}


def list_alert_records(
    db: Session,
    site_id: str | None,
    severity: str | None,
    status: str | None,
    limit: int,
    offset: int,
):
    query = select(Alert)
    if site_id is not None:
        query = query.where(Alert.site_id == site_id)
    if severity is not None:
        query = query.where(Alert.severity == severity)
    if status is not None:
        query = query.where(Alert.status == status)
    query = query.order_by(Alert.timestamp.desc()).limit(limit).offset(offset)
    return db.scalars(query).all()


@app.get(
    "/alerts",
    response_model=list[AlertResponse],
    dependencies=[Depends(require_dashboard_key)],
)
@app.get(
    "/api/alerts",
    response_model=list[AlertResponse],
    include_in_schema=False,
    dependencies=[Depends(require_dashboard_key)],
)
def list_alerts(
    site_id: str | None = None,
    severity: str | None = None,
    status: Literal["new", "acknowledged", "resolved"] | None = None,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
):
    return list_alert_records(db, site_id, severity, status, limit, offset)


@app.get(
    "/sites/{site_id}/alerts",
    response_model=list[AlertResponse],
    dependencies=[Depends(require_dashboard_key)],
)
def list_site_alerts(
    site_id: str,
    severity: str | None = None,
    status: Literal["new", "acknowledged", "resolved"] | None = None,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
):
    return list_alert_records(db, site_id, severity, status, limit, offset)


@app.patch(
    "/alerts/{alert_id}",
    response_model=AlertResponse,
    dependencies=[Depends(require_dashboard_key)],
)
def update_alert_status(
    alert_id: str,
    status: Literal["new", "acknowledged", "resolved"] = Query(
        ...,
        description="Allowed values: new, acknowledged, resolved",
    ),
    x_changed_by: str | None = Header(default="dashboard", alias="X-Changed-By"),
    db: Session = Depends(get_db),
):
    alert = db.get(Alert, alert_id)
    if alert is None:
        raise HTTPException(status_code=404, detail="Alert not found")

    now = datetime.now(timezone.utc)
    alert.status = status
    alert.changed_by = x_changed_by or "dashboard"
    if status == "acknowledged":
        alert.acknowledged_at = now
    elif status == "resolved":
        alert.resolved_at = now

    db.commit()
    db.refresh(alert)
    return alert


_watchman_status: dict[str, str | None] = {"mode": "hybrid", "consumer": None, "last_seen": None}


@app.post("/watchman/heartbeat")
def watchman_heartbeat(payload: dict):
    mode = payload.get("mode")
    if mode not in ("hybrid", "rules_only"):
        raise HTTPException(status_code=422, detail="mode must be hybrid or rules_only")
    _watchman_status["mode"] = mode
    _watchman_status["consumer"] = payload.get("consumer")
    _watchman_status["last_seen"] = datetime.now(timezone.utc).isoformat()
    return {"status": "ok", "mode": mode}


@app.get("/watchman/status", dependencies=[Depends(require_dashboard_key)])
def get_watchman_status():
    last_seen = _watchman_status.get("last_seen")
    heartbeat_status = "unknown"

    if last_seen:
        heartbeat_time = datetime.fromisoformat(last_seen)
        heartbeat_age = (datetime.now(timezone.utc) - heartbeat_time).total_seconds()
        heartbeat_status = "online" if heartbeat_age <= 45 else "offline"

    return {**_watchman_status, "status": heartbeat_status}


def get_redis_client():
    redis_url = os.getenv("REDIS_URL", "")
    if not redis_url:
        return None
    return redis.Redis.from_url(redis_url, decode_responses=True, socket_timeout=2.0)


@app.get("/runtime-logs", dependencies=[Depends(require_dashboard_key)])
def get_runtime_logs(
    site_id: str | None = None,
    limit: int = Query(default=50, ge=1, le=200),
):
    client = get_redis_client()
    if client is None:
        raise HTTPException(status_code=503, detail="Runtime logs unavailable")
    try:
        fetch_count = limit * 4 if site_id else limit
        raw_entries = client.xrevrange("security:requests", "+", "-", count=fetch_count)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Runtime logs unavailable: {type(exc).__name__}")

    items = []
    for entry_id, fields in raw_entries:
        if site_id and fields.get("site_id") != site_id:
            continue
        items.append({
            "id": entry_id,
            "ts": float(fields["ts"]) if fields.get("ts") else None,
            "site_id": fields.get("site_id"),
            "ip": fields.get("ip"),
            "method": fields.get("method"),
            "path": fields.get("path"),
            "query_length": int(fields["query_length"]) if fields.get("query_length") is not None else 0,
            "status": int(fields["status"]) if fields.get("status") is not None else 0,
            "duration_ms": float(fields["duration_ms"]) if fields.get("duration_ms") is not None else 0.0,
            "bytes": int(fields["bytes"]) if fields.get("bytes") is not None else 0,
            "ua": fields.get("user_agent", fields.get("ua", "")),
        })
        if len(items) >= limit:
            break
    return items


@app.get("/stats", dependencies=[Depends(require_dashboard_key)])
def get_stats(db: Session = Depends(get_db)):
    severity_rows = db.execute(
        select(Alert.severity, func.count()).group_by(Alert.severity)
    ).all()
    threat_rows = db.execute(
        select(Alert.threat_type, func.count()).group_by(Alert.threat_type)
    ).all()

    now = datetime.now(timezone.utc)
    start = now - timedelta(minutes=60)
    recent_alerts = db.scalars(
        select(Alert.timestamp).where(Alert.timestamp >= start)
    ).all()

    per_minute = Counter()
    for timestamp in recent_alerts:
        if timestamp.tzinfo is None:
            timestamp = timestamp.replace(tzinfo=timezone.utc)
        minute = timestamp.astimezone(timezone.utc).replace(second=0, microsecond=0)
        per_minute[minute.isoformat()] += 1

    minute_series = []
    first_minute = start.replace(second=0, microsecond=0)
    for index in range(61):
        minute = first_minute + timedelta(minutes=index)
        minute_series.append(
            {"minute": minute.isoformat(), "count": per_minute.get(minute.isoformat(), 0)}
        )

    return {
        "total_alerts": db.scalar(select(func.count()).select_from(Alert)),
        "by_severity": {severity: count for severity, count in severity_rows},
        "by_threat_type": {threat_type: count for threat_type, count in threat_rows},
        "alerts_per_minute": minute_series,
    }

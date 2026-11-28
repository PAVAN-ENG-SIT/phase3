import json
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


MAX_FEATURES_BYTES = 16 * 1024


class AlertCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: str = "1.1"
    alert_id: str = Field(min_length=1, max_length=36)
    timestamp: datetime

    window_start: datetime | None = None
    window_end: datetime | None = None

    site_id: str = Field(min_length=1, max_length=100)
    owner: str | None = Field(default=None, max_length=100)

    src_ip: str = Field(min_length=1, max_length=45)
    dst_ip: str | None = Field(default=None, max_length=45)
    dst_port: int | None = Field(default=None, ge=1, le=65535)

    threat_type: str = Field(min_length=1, max_length=50)

    detected_by: Literal["rule", "rules", "ml", "hybrid"] | None = None
    rule_triggered: str | None = Field(default=None, max_length=100)
    ml_flag: bool | None = None
    ml_status: Literal["ok", "unavailable"] | None = None
    anomaly_score: float | None = Field(default=None, ge=0, le=1)

    severity: Literal["Low", "Medium", "High", "Critical"]
    features: dict[str, Any] | None = None

    status: Literal["new", "acknowledged", "resolved"] = "new"

    @field_validator("features")
    @classmethod
    def check_features_size(cls, v: dict[str, Any] | None) -> dict[str, Any] | None:
        if v is not None:
            encoded = json.dumps(v).encode("utf-8")
            if len(encoded) > MAX_FEATURES_BYTES:
                raise ValueError("features payload exceeds 16 KB limit")
        return v


class AlertResponse(AlertCreate):
    model_config = ConfigDict(
        extra="forbid",
        from_attributes=True,
    )

    acknowledged_at: datetime | None = None
    resolved_at: datetime | None = None
    changed_by: str | None = None

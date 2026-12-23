"""Shared native payload guards used by HTTP adapters and lifecycle observers."""

from typing import Any

from .errors import ApiClientError


def failure(
    code: str, kind: str = "transport", status: int | None = None
) -> ApiClientError:
    return ApiClientError(
        {
            "message": "Runtime operation failed: " + code,
            "code": code,
            "type": kind,
            "status": status,
        }
    )


def record(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise failure("transport_protocol_error")
    return value

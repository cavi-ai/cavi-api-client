"""OpenClaw lifecycle via authenticated, bounded WebSocket RPC."""

from __future__ import annotations
import asyncio
import inspect
import json
from importlib import metadata
from urllib.parse import urlsplit
from uuid import uuid4

from .native import (
    NativeRuntimeClient,
    add_usage,
    decode,
    failure,
    numeric,
    record,
    required,
    validate_body,
    validate_run,
)

OPENCLAW_CANCELLED_STOP_REASONS = frozenset(
    {"aborted", "stop", "rpc", "restart", "superseded"}
)
MAX_REMEMBERED_RUN_SESSIONS = 256


class OpenClawClient(NativeRuntimeClient):
    provider_kind = "openclaw"

    def __init__(
        self,
        *,
        ws_url: str,
        client_id: str,
        auth_token=None,
        scopes=(),
        client_mode="webchat",
        protocol_version=4,
        device_signer=None,
        **options,
    ):
        super().__init__(**options)
        parsed = urlsplit(ws_url)
        if (
            parsed.scheme not in ("ws", "wss")
            or not parsed.hostname
            or parsed.username
            or parsed.password
            or parsed.fragment
        ):
            raise failure("invalid_config", "configuration")
        required(client_id, "client_id")
        if type(protocol_version) is not int or protocol_version < 1:
            raise failure("invalid_config", "configuration")
        if not isinstance(scopes, (list, tuple)) or any(
            not isinstance(s, str) or not s.strip() for s in scopes
        ):
            raise failure("invalid_config", "configuration")
        self._url = ws_url
        try:
            client_version = metadata.version("cavi-api-client")
        except metadata.PackageNotFoundError:
            client_version = "development"
        self._profile = {
            "minProtocol": protocol_version,
            "maxProtocol": protocol_version,
            "client": {
                "id": client_id,
                "version": client_version,
                "platform": "python",
                "mode": client_mode,
            },
            "role": "operator",
            "scopes": list(dict.fromkeys(scopes)),
            "caps": [],
        }
        if auth_token:
            self._profile["auth"] = {"token": auth_token, "password": auth_token}
        self._signer = device_signer
        self._ws = None
        self._methods = None
        self._lock = asyncio.Lock()
        self._active = None
        self._run_sessions: dict[str, str] = {}

    async def _disconnect(self):
        ws, self._ws = self._ws, None
        self._methods = None
        if ws is not None:
            await ws.close()

    async def close(self):
        self._closed = True
        active = self._active
        if active is not None and active is not asyncio.current_task():
            active.cancel()
            await asyncio.gather(active, return_exceptions=True)
        await self._disconnect()

    async def _receive(self):
        raw = await self._ws.recv()
        if isinstance(raw, str):
            raw = raw.encode()
        if len(raw) > self.max_response_bytes:
            raise failure("transport_protocol_error")
        return record(decode(raw))

    async def _exchange(self, method, params):
        self._check_open()
        identifier = str(uuid4())
        frame = json.dumps(
            {"type": "req", "id": identifier, "method": method, "params": params},
            allow_nan=False,
        )
        if len(frame.encode()) > self.max_response_bytes:
            raise failure("validation_failed", "validation")
        await self._ws.send(frame)
        while True:
            reply = await self._receive()
            if reply.get("type") == "event":
                continue
            if (
                reply.get("type") != "res"
                or reply.get("id") != identifier
                or type(reply.get("ok")) is not bool
            ):
                raise failure("transport_protocol_error")
            if not reply["ok"]:
                raise failure("gateway_error")
            if "payload" not in reply:
                raise failure("transport_protocol_error")
            return reply["payload"]

    async def _connect(self):
        try:
            from websockets.asyncio.client import connect
        except ImportError:
            raise failure("invalid_config", "configuration") from None
        self._ws = await connect(
            self._url,
            max_size=self.max_response_bytes,
            max_queue=16,
            open_timeout=self.timeout,
            close_timeout=1,
            proxy=None,
        )
        self._check_open()
        challenge = await self._receive()
        if (
            challenge.get("type") != "event"
            or challenge.get("event") != "connect.challenge"
        ):
            raise failure("transport_protocol_error")
        nonce = record(challenge.get("payload")).get("nonce")
        if not isinstance(nonce, str) or not nonce:
            raise failure("transport_protocol_error")
        from copy import deepcopy

        params = deepcopy(self._profile)
        if self._signer is not None:
            device = self._signer(nonce, deepcopy(params))
            if inspect.isawaitable(device):
                device = await device
            params["device"] = record(device)
        hello = record(await self._exchange("connect", params))
        if (
            hello.get("type") != "hello-ok"
            or hello.get("protocol") != params["minProtocol"]
        ):
            raise failure("transport_protocol_error")
        methods = hello.get("features", {}).get("methods")
        if methods is not None:
            if not isinstance(methods, list) or any(
                not isinstance(m, str) for m in methods
            ):
                raise failure("transport_protocol_error")
            self._methods = frozenset(methods)

    async def _rpc(self, method, params):
        self._check_open()
        async with self._lock:
            self._check_open()
            self._active = asyncio.current_task()
            try:
                async with asyncio.timeout(self.timeout):
                    if self._ws is None:
                        await self._connect()
                    if self._methods is not None and method not in self._methods:
                        raise failure("endpoint_not_found")
                    return await self._exchange(method, params)
            except BaseException as error:
                await self._disconnect()
                if isinstance(error, (asyncio.CancelledError, TimeoutError)):
                    raise
                from .errors import ApiClientError

                if isinstance(error, ApiClientError):
                    raise
                raise failure("request_failed") from None
            finally:
                self._active = None

    async def start_run(self, body):
        self._check_open()
        body = validate_body(body)
        if body.get("dryRun"):
            return self._dry_run(body.get("model"))
        metadata = body.get("metadata", {})
        source = body.get("source", {})
        identifier = next(
            (
                metadata[k].strip()
                for k in (
                    "idempotencyKey",
                    "idempotency_key",
                    "messageId",
                    "mobileMessageId",
                )
                if isinstance(metadata.get(k), str) and metadata[k].strip()
            ),
            "cavi-run-" + str(uuid4()),
        )
        text = (
            body["input"]
            if isinstance(body["input"], str)
            else "\n".join(
                (m["role"].strip() + ": " if m["role"].strip() else "")
                + (
                    m["content"]
                    if isinstance(m["content"], str)
                    else json.dumps(m["content"], separators=(",", ":"))
                )
                for m in body["input"]
            )
        )
        params = {
            "sessionKey": body.get("sessionKey")
            or body.get("session_key")
            or body.get("session_id")
            or "main",
            "message": text,
            "idempotencyKey": identifier,
        }
        if body.get("session_id"):
            params["sessionId"] = body["session_id"]
        for field, keys in (
            ("thinking", ("thinking", "thinkingLevel", "reasoning")),
            ("fastMode", ("fastMode", "fast_mode")),
            ("deliver", ("deliver",)),
            ("timeoutMs", ("timeoutMs", "timeout_ms")),
        ):
            for key in keys:
                if key in metadata:
                    params[field] = metadata[key]
                    break
        for key in (
            "originatingChannel",
            "originatingTo",
            "originatingAccountId",
            "originatingThreadId",
        ):
            if source.get(key):
                params[key] = source[key]
        if body.get("attachments"):
            params["attachments"] = body["attachments"]
        raw = record(await self._rpc("chat.send", params))
        status = self._normalize(raw, identifier, "started")
        key = next(
            (
                raw[name].strip()
                for name in ("sessionKey", "session_key", "key")
                if isinstance(raw.get(name), str) and raw[name].strip()
            ),
            params["sessionKey"],
        )
        if isinstance(key, str) and key.strip():
            self._run_sessions.setdefault(status["run_id"], key.strip())
            if len(self._run_sessions) > MAX_REMEMBERED_RUN_SESSIONS:
                del self._run_sessions[next(iter(self._run_sessions))]
        return status

    async def get_run(self, run_id):
        required(run_id, "run_id")
        return self._normalize(
            await self._rpc("agent.wait", {"runId": run_id.strip(), "timeoutMs": 0}),
            run_id.strip(),
            "unknown",
        )

    async def cancel_run(self, run_id: str, *, session_key: str | None = None):
        required(run_id, "run_id")
        run_id = run_id.strip()
        if session_key is not None:
            required(session_key, "session_key")
        key = session_key.strip() if session_key is not None else self._run_sessions.get(run_id)
        params = {"runId": run_id}
        if key:
            params["key"] = key
        raw = record(await self._rpc("sessions.abort", params))
        return {
            "status": raw.get("status")
            or ("aborted" if raw.get("aborted") is True else "unknown")
        }

    def _normalize(self, raw, identifier, default):
        raw = record(raw)

        def string(*keys):
            return next(
                (
                    raw[k].strip()
                    for k in keys
                    if isinstance(raw.get(k), str) and raw[k].strip()
                ),
                None,
            )

        run = {
            "run_id": string("run_id", "runId", "id") or identifier,
            "status": string("status", "state", "phase") or default,
            "object": string("object") or "openclaw.run",
        }
        state = run["status"]
        error_msg = string("error", "errorMessage")
        stop_reason = string("stopReason", "stop_reason")
        ended_at = raw.get("endedAt") if "endedAt" in raw else raw.get("ended_at")
        has_ended_at = numeric(ended_at) or (
            isinstance(ended_at, str) and bool(ended_at.strip())
        )
        if stop_reason is not None and stop_reason in OPENCLAW_CANCELLED_STOP_REASONS:
            normalized = "cancelled"
        elif state == "timeout":
            normalized = "failed" if (has_ended_at or error_msg is not None) else "running"
        else:
            normalized = {
                "ok": "completed",
                "aborted": "cancelled",
                "canceled": "cancelled",
                "cancelled": "cancelled",
                "pending": "running",
                "timed_out": "failed",
                "error": "failed",
            }.get(state, state)
        if normalized != state:
            run["provider_status"] = state
            run["status"] = normalized
        for field, keys in (
            ("session_id", ("session_id", "sessionId", "sessionKey", "key")),
            ("output", ("output", "text")),
            ("response", ("response", "message")),
            ("error", ("error", "errorMessage")),
        ):
            value = (
                next((raw[k] for k in keys if isinstance(raw.get(k), str)), None)
                if field in ("output", "response")
                else string(*keys)
            )
            if value is not None:
                run[field] = value
        terminal_reply = raw.get("terminalReply")
        if (
            "output" not in run
            and isinstance(terminal_reply, dict)
            and terminal_reply.get("disposition") == "visible"
            and isinstance(terminal_reply.get("text"), str)
        ):
            run["output"] = terminal_reply["text"]
        return validate_run(add_usage(run, raw.get("usage")))

"""Pi coding agent lifecycle: one owned ``pi --mode rpc`` subprocess per run."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Mapping
from copy import deepcopy
import json
import os
from typing import Any

from .native import (
    NativeRuntimeClient,
    add_usage,
    decode,
    failure,
    numeric,
    record,
    required,
    validate_body,
)

RESERVED_ARGS = ("--mode", "--print", "-p", "--model", "--no-session", "--session-dir")
DIALOG_METHODS = frozenset(("select", "confirm", "input", "editor"))
COMPLETED_STOP_REASONS = frozenset(("stop", "length", "toolUse"))
DEFAULT_MAX_FRAME_BYTES = 16 * 1024 * 1024
SHUTDOWN_GRACE_SECONDS = 5.0
USAGE_FIELDS = (
    ("input", "input_tokens"),
    ("output", "output_tokens"),
    ("cacheRead", "cache_read_input_tokens"),
    ("cacheWrite", "cache_creation_input_tokens"),
    ("totalTokens", "total_tokens"),
)


def _optional_text(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        raise failure("invalid_config", "configuration")
    return value.strip()


def validate_args(args: Any) -> tuple[str, ...]:
    if args is None:
        return ()
    if not isinstance(args, (list, tuple)):
        raise failure("invalid_config", "configuration")
    for arg in args:
        if not isinstance(arg, str) or not arg:
            raise failure("invalid_config", "configuration")
        if arg.partition("=")[0] in RESERVED_ARGS:
            raise failure("invalid_config", "configuration")
    return tuple(args)


def run_request(body: Any, default_model: str | None) -> dict[str, str]:
    """Reduce a universal run request to the message, model, and instructions."""
    validate_body(body)
    if (
        not isinstance(body["input"], str)
        or not body["input"].strip()
        or body.get("tools")
        or body.get("metadata")
    ):
        raise failure("validation_failed", "validation")
    request = {"message": body["input"]}
    if "model" in body:
        model = body["model"]
        if not isinstance(model, str) or not model.strip():
            raise failure("validation_failed", "validation")
        request["model"] = model.strip()
    elif default_model is not None:
        request["model"] = default_model
    if body.get("instructions", "").strip():
        request["instructions"] = body["instructions"]
    return request


def process_args(
    args: tuple[str, ...], session_dir: str | None, request: Mapping[str, str]
) -> list[str]:
    return [
        *args,
        "--mode",
        "rpc",
        *(["--no-session"] if session_dir is None else ["--session-dir", session_dir]),
        *(["--model", request["model"]] if "model" in request else []),
        *(
            ["--append-system-prompt", request["instructions"]]
            if "instructions" in request
            else []
        ),
    ]


def read_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        raise failure("transport_protocol_error")
    text = ""
    for block in content:
        block = record(block)
        if not isinstance(block.get("type"), str):
            raise failure("transport_protocol_error")
        if block["type"] == "text":
            if not isinstance(block.get("text"), str):
                raise failure("transport_protocol_error")
            text += block["text"]
    return text


class RunAccumulator:
    """Collect authoritative assistant messages and map the settled run."""

    def __init__(self, run_id: str):
        self.run_id = run_id
        self.last: dict[str, Any] | None = None
        self.usage: dict[str, int | float] | None = None

    def observe(self, event: Mapping[str, Any]) -> None:
        if event["type"] != "message_end":
            return
        message = record(event.get("message"))
        if message.get("role") != "assistant":
            return
        for key in ("provider", "model", "stopReason"):
            if not isinstance(message.get(key), str) or not message[key].strip():
                raise failure("transport_protocol_error")
        last = {
            "provider": message["provider"],
            "model": message["model"],
            "stopReason": message["stopReason"],
            "output": read_text(message.get("content")),
        }
        if isinstance(message.get("errorMessage"), str) and message["errorMessage"].strip():
            last["errorMessage"] = message["errorMessage"].strip()
        if isinstance(message.get("rawStopReason"), str) and message["rawStopReason"].strip():
            last["rawStopReason"] = message["rawStopReason"]
        self.last = last
        usage = message.get("usage")
        if usage is None:
            return
        usage = record(usage)
        totals = self.usage or {target: 0 for _, target in USAGE_FIELDS}
        for source, target in USAGE_FIELDS:
            if source in usage:
                if not numeric(usage[source]):
                    raise failure("transport_protocol_error")
                totals[target] += usage[source]
        if "reasoning" in usage:
            if not numeric(usage["reasoning"]):
                raise failure("transport_protocol_error")
            totals["reasoning_tokens"] = totals.get("reasoning_tokens", 0) + usage["reasoning"]
        self.usage = totals

    def handled(self) -> dict[str, Any]:
        return {"run_id": self.run_id, "status": "completed"}

    def settle(self, aborted: bool) -> dict[str, Any]:
        last = self.last
        run: dict[str, Any] = {"run_id": self.run_id, "status": "completed"}
        if last is not None:
            run["model"] = last["provider"] + "/" + last["model"]
            run["output"] = last["output"]
        if self.usage is not None:
            add_usage(run, dict(self.usage))
        if aborted or (last is not None and last["stopReason"] == "aborted"):
            run["status"] = "cancelled"
            return run
        if last is None:
            run["status"] = "failed"
            run["error"] = "pi: run settled without an assistant message"
            return run
        if last["stopReason"] in COMPLETED_STOP_REASONS:
            return run
        run["status"] = "failed"
        run["error"] = (
            last.get("errorMessage", "pi: run failed")
            if last["stopReason"] == "error"
            else "pi: run settled with stop reason " + last["stopReason"]
        )
        run["errorDetails"] = {"reason": last.get("rawStopReason", last["stopReason"])}
        return run


class _RpcProcess:
    """Strict JSON Lines RPC over one child; every failure is terminal."""

    def __init__(self, process: asyncio.subprocess.Process, on_stderr):
        self.process = process
        self.failure: BaseException | None = None
        self._pending: dict[str, tuple[str, asyncio.Future]] = {}
        self._events: asyncio.Queue = asyncio.Queue()
        self._ids = 0
        self._reader = asyncio.create_task(self._read())
        self._stderr = (
            asyncio.create_task(self._drain_stderr(on_stderr))
            if on_stderr is not None and process.stderr is not None
            else None
        )

    @classmethod
    async def start(cls, command, args, cwd, env, limit, on_stderr) -> "_RpcProcess":
        try:
            process = await asyncio.create_subprocess_exec(
                command,
                *args,
                cwd=cwd,
                env=env,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=(
                    asyncio.subprocess.PIPE
                    if on_stderr is not None
                    else asyncio.subprocess.DEVNULL
                ),
                limit=limit,
            )
        except OSError:
            raise failure("transport_unavailable") from None
        return cls(process, on_stderr)

    async def _drain_stderr(self, on_stderr) -> None:
        assert self.process.stderr is not None
        while chunk := await self.process.stderr.read(65536):
            try:
                on_stderr(chunk)
            except Exception:
                pass

    async def _read(self) -> None:
        assert self.process.stdout is not None
        try:
            while True:
                try:
                    line = await self.process.stdout.readline()
                except ValueError:
                    raise failure("transport_protocol_error") from None
                if not line:
                    break
                if not line.endswith(b"\n"):
                    raise failure("transport_protocol_error")
                line = line[:-1]
                if line.endswith(b"\r"):
                    line = line[:-1]
                if line:
                    self._dispatch(decode(line))
            self._end(failure("transport_unavailable"))
        except Exception as error:  # noqa: BLE001 - every reader failure ends the process
            self._end(error)
            if self.process.returncode is None:
                try:
                    self.process.terminate()
                except ProcessLookupError:
                    pass

    def _dispatch(self, value: Any) -> None:
        message = record(value)
        kind = message.get("type")
        if not isinstance(kind, str) or not kind.strip():
            raise failure("transport_protocol_error")
        if kind == "response":
            identifier = message.get("id")
            if (
                not isinstance(identifier, str)
                or not isinstance(message.get("command"), str)
                or type(message.get("success")) is not bool
            ):
                raise failure("transport_protocol_error")
            entry = self._pending.pop(identifier, None)
            if entry is None:
                return
            command, future = entry
            if future.done():
                return
            if message["command"] != command:
                future.set_exception(failure("transport_protocol_error"))
            elif message["success"]:
                future.set_result(message)
            else:
                future.set_exception(failure("request_failed"))
            return
        if kind == "extension_ui_request":
            if message.get("method") in DIALOG_METHODS and isinstance(message.get("id"), str):
                self._write({"type": "extension_ui_response", "id": message["id"], "cancelled": True})
            return
        self._events.put_nowait(message)

    def _signal(self) -> None:
        self._events.put_nowait(None)

    def _end(self, reason: BaseException) -> None:
        if self.failure is not None:
            return
        self.failure = reason
        for _, future in self._pending.values():
            if not future.done():
                future.set_exception(reason)
                future.exception()
        self._pending.clear()
        self._signal()

    def _write(self, value: Mapping[str, Any]) -> bool:
        stdin = self.process.stdin
        if stdin is None or stdin.is_closing():
            return False
        try:
            stdin.write(
                json.dumps(value, allow_nan=False, separators=(",", ":")).encode() + b"\n"
            )
        except (OSError, RuntimeError):
            return False
        return True

    async def request(self, command: dict[str, Any], timeout: float) -> dict[str, Any]:
        if self.failure is not None:
            raise self.failure
        self._ids += 1
        identifier = "cavi-" + str(self._ids)
        future = asyncio.get_running_loop().create_future()
        self._pending[identifier] = (command["type"], future)
        if not self._write({"id": identifier, **command}):
            self._pending.pop(identifier, None)
            raise self.failure or failure("transport_unavailable")
        try:
            assert self.process.stdin is not None
            await self.process.stdin.drain()
        except (OSError, RuntimeError):
            pass
        try:
            async with asyncio.timeout(timeout):
                return await asyncio.shield(future)
        except TimeoutError:
            self._pending.pop(identifier, None)
            raise TimeoutError("Runtime request deadline exceeded") from None

    async def next_event(self) -> dict[str, Any]:
        event = await self._events.get()
        if event is None:
            self._signal()
            raise self.failure or failure("transport_unavailable")
        return event

    async def close(self) -> None:
        self._end(failure("transport_unavailable"))
        if self.process.returncode is None:
            try:
                if self.process.stdin is not None:
                    self.process.stdin.close()
            except (OSError, RuntimeError):
                pass
            try:
                self.process.terminate()
            except ProcessLookupError:
                pass
            try:
                async with asyncio.timeout(SHUTDOWN_GRACE_SECONDS):
                    await self.process.wait()
            except TimeoutError:
                try:
                    self.process.kill()
                except ProcessLookupError:
                    pass
                await self.process.wait()
        for task in (self._reader, self._stderr):
            if task is not None and not task.done():
                task.cancel()
        await asyncio.gather(
            *(task for task in (self._reader, self._stderr) if task is not None),
            return_exceptions=True,
        )


class PiClient(NativeRuntimeClient):
    """Run each prompt in a fresh Pi RPC process in ``cwd``. Requires the ``pi`` CLI."""

    provider_kind = "pi"

    def __init__(
        self,
        *,
        cwd: str,
        command: str = "pi",
        args: list[str] | tuple[str, ...] | None = None,
        env: Mapping[str, str] | None = None,
        default_model: str | None = None,
        session_dir: str | None = None,
        run_timeout: float | None = None,
        on_stderr: Callable[[bytes], None] | None = None,
        max_response_bytes: int = DEFAULT_MAX_FRAME_BYTES,
        **options,
    ):
        super().__init__(max_response_bytes=max_response_bytes, **options)
        if not isinstance(cwd, str) or not cwd.strip() or not os.path.isabs(cwd):
            raise failure("invalid_config", "configuration")
        if not isinstance(command, str) or not command.strip():
            raise failure("invalid_config", "configuration")
        if env is not None and (
            not isinstance(env, Mapping)
            or any(not isinstance(k, str) or not isinstance(v, str) for k, v in env.items())
        ):
            raise failure("invalid_config", "configuration")
        if run_timeout is not None and (not numeric(run_timeout) or run_timeout <= 0):
            raise failure("invalid_config", "configuration")
        if on_stderr is not None and not callable(on_stderr):
            raise failure("invalid_config", "configuration")
        self.cwd = cwd
        self.command = command.strip()
        self.args = validate_args(args)
        self.env = None if env is None else dict(env)
        self.default_model = _optional_text(default_model)
        self.session_dir = _optional_text(session_dir)
        self.run_timeout = run_timeout
        self.on_stderr = on_stderr
        self._active: dict[str, dict[str, Any]] = {}
        self._processes: set[_RpcProcess] = set()
        self._cleanup_tasks: set[asyncio.Task] = set()

    async def close(self):
        self._closed = True
        processes = tuple(self._processes)
        await asyncio.gather(
            *(self._abort_and_close(process) for process in processes),
            return_exceptions=True,
        )
        if self._cleanup_tasks:
            await asyncio.gather(*self._cleanup_tasks, return_exceptions=True)

    async def _abort_and_close(self, process: _RpcProcess, abort: bool = True) -> None:
        try:
            if abort and process.failure is None:
                try:
                    await process.request({"type": "abort"}, self.timeout)
                except Exception:  # noqa: BLE001 - best effort
                    pass
            await process.close()
        finally:
            self._processes.discard(process)

    async def start_run(self, body: dict) -> dict:
        self._check_open()
        request = run_request(body, self.default_model)
        if body.get("dryRun"):
            return self._dry_run(request.get("model"))
        process = await _RpcProcess.start(
            self.command,
            process_args(self.args, self.session_dir, request),
            self.cwd,
            None if self.env is None else {**os.environ, **self.env},
            self.max_response_bytes,
            self.on_stderr,
        )
        self._processes.add(process)
        run_id = None
        settled = False
        try:
            state = record(
                (await process.request({"type": "get_state"}, self.timeout)).get("data")
            )
            run_id = state.get("sessionId")
            if (
                not isinstance(run_id, str)
                or not run_id.strip()
                or state.get("isStreaming", False) is not False
                or run_id in self._active
            ):
                run_id = None
                raise failure("transport_protocol_error")
            active: dict[str, Any] = {"process": process, "result": None}
            self._active[run_id] = active
            accumulator = RunAccumulator(run_id)
            prompt = record(
                (
                    await process.request(
                        {"type": "prompt", "message": request["message"]}, self.timeout
                    )
                ).get("data")
            )
            disposition = prompt.get("disposition")
            if disposition == "handled":
                run = accumulator.handled()
            elif disposition == "started":
                try:
                    async with asyncio.timeout(self.run_timeout):
                        run = await self._settle(process, accumulator)
                except TimeoutError:
                    self._remember({"run_id": run_id, "status": "cancelled"})
                    raise TimeoutError("Runtime run deadline exceeded") from None
            else:
                raise failure("transport_protocol_error")
            settled = True
            active["result"] = run
            return self._remember(run)
        except asyncio.CancelledError:
            if run_id is not None:
                self._remember({"run_id": run_id, "status": "cancelled"})
            raise
        finally:
            if run_id is not None:
                self._active.pop(run_id, None)
            cleanup = asyncio.create_task(self._abort_and_close(process, not settled))
            self._cleanup_tasks.add(cleanup)
            cleanup.add_done_callback(self._cleanup_tasks.discard)
            await asyncio.shield(cleanup)

    async def _settle(self, process: _RpcProcess, accumulator: RunAccumulator) -> dict:
        while True:
            event = await process.next_event()
            accumulator.observe(event)
            if event["type"] == "agent_settled":
                if type(event.get("aborted")) is not bool:
                    raise failure("transport_protocol_error")
                return accumulator.settle(event["aborted"])

    async def get_run(self, run_id: str) -> dict:
        self._check_open()
        required(run_id, "run_id")
        if run_id in self._active:
            return {"run_id": run_id, "status": "running"}
        return deepcopy(
            self._runs.get(
                run_id,
                {
                    "run_id": run_id,
                    "status": "unknown",
                    "error": "Synchronous run is not retained by this client",
                },
            )
        )

    async def cancel_run(self, run_id: str) -> dict:
        self._check_open()
        required(run_id, "run_id")
        active = self._active.get(run_id)
        if active is None:
            return {"status": self._runs.get(run_id, {}).get("status", "unknown")}
        try:
            await active["process"].request({"type": "abort"}, self.timeout)
        except Exception:
            if active["result"] is not None:
                return {"status": active["result"]["status"]}
            raise
        return {"status": (active["result"] or {}).get("status", "cancelled")}

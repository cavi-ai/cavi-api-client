"""Pi native client tests against a scripted RPC subprocess (no Node or Pi needed)."""

import asyncio
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

from cavi_runtime import ApiClientError, create_runtime_client

HERE = Path(__file__).resolve().parent
FAKE_PI = str(HERE / "fake_pi.py")
CASES = json.loads((HERE / "pi-cases.json").read_text())
COMPLETED = [
    {
        "type": "message_end",
        "message": {
            "role": "assistant",
            "content": [{"type": "text", "text": "done"}],
            "provider": "faux",
            "model": "scripted",
            "stopReason": "stop",
        },
    },
    {"type": "agent_settled", "aborted": False},
]


class PiNativeClient(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.log = Path(self.directory.name) / "pi.log"

    async def asyncTearDown(self):
        self.directory.cleanup()

    def client(self, case=None, **options):
        env = {"FAKE_PI_CASE": json.dumps(case or {}), "FAKE_PI_LOG": str(self.log)}
        env.update(options.pop("env", {}))
        options.setdefault("timeout", 10)
        return create_runtime_client(
            "pi",
            cwd=self.directory.name,
            command=sys.executable,
            args=[FAKE_PI, *options.pop("args", [])],
            env=env,
            **options,
        )

    def entries(self):
        if not self.log.exists():
            return []
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def commands(self):
        return [entry["command"] for entry in self.entries() if "command" in entry]

    async def test_shared_typescript_transcripts(self):
        for case in CASES:
            with self.subTest(case["name"]):
                self.log.unlink(missing_ok=True)
                async with self.client(case) as client:
                    run = await client.start_run(case["body"])
                    self.assertEqual(run, case["run"])
                    self.assertEqual(await client.get_run(run["run_id"]), case["run"])
                start = self.entries()[0]
                self.assertEqual(start["argv"], case["args"])
                self.assertEqual(
                    os.path.realpath(start["cwd"]), os.path.realpath(self.directory.name)
                )
                self.assertEqual(
                    [command["type"] for command in self.commands()],
                    ["get_state", "prompt"],
                )
                self.assertEqual(self.commands()[1]["message"], case["body"]["input"])

    async def test_configuration_and_request_validation(self):
        for options in (
            {"cwd": "relative"},
            {"cwd": ""},
            {"cwd": "/repo", "command": " "},
            {"cwd": "/repo", "args": ["--mode"]},
            {"cwd": "/repo", "args": ["--model=x"]},
            {"cwd": "/repo", "args": [""]},
            {"cwd": "/repo", "args": "--offline"},
            {"cwd": "/repo", "env": {"A": 1}},
            {"cwd": "/repo", "run_timeout": 0},
            {"cwd": "/repo", "default_model": " "},
            {"cwd": "/repo", "on_stderr": "x"},
        ):
            with self.subTest(options):
                with self.assertRaises(ApiClientError) as caught:
                    create_runtime_client("pi", **options)
                self.assertEqual(caught.exception.code, "invalid_config")
        async with create_runtime_client(
            "pi", cwd="/repo", command="/nonexistent/pi", default_model="faux/scripted"
        ) as client:
            dry = await client.start_run({"input": "x", "dryRun": True})
            self.assertEqual((dry["status"], dry["model"]), ("dry_run", "faux/scripted"))
            caps = await client.get_runtime_capabilities()
            self.assertEqual(caps["providerKind"], "pi")
            self.assertFalse(caps["supports"]["streaming"])
            for body in (
                {"input": [{"role": "user", "content": "x"}]},
                {"input": " "},
                {"input": "x", "tools": [{"name": "t"}]},
                {"input": "x", "metadata": {"a": 1}},
                {"input": "x", "model": ""},
            ):
                with self.subTest(body):
                    with self.assertRaises(ApiClientError) as caught:
                        await client.start_run(body)
                    self.assertEqual(caught.exception.code, "validation_failed")

    async def test_default_model_session_dir_and_environment(self):
        async with self.client(
            {"records": COMPLETED},
            args=["--offline"],
            default_model="faux/scripted",
            session_dir="/var/pi",
            env={"FAKE_PI_ENV": "set"},
        ) as client:
            run = await client.start_run({"input": "hello"})
        self.assertEqual(run["output"], "done")
        start = self.entries()[0]
        self.assertEqual(
            start["argv"],
            ["--offline", "--mode", "rpc", "--session-dir", "/var/pi", "--model", "faux/scripted"],
        )
        self.assertEqual(start["env"], "set")

    async def test_unknown_running_and_cancelled_runs(self):
        async with self.client({"records": []}) as client:
            self.assertEqual((await client.get_run("foreign"))["status"], "unknown")
            self.assertEqual(await client.cancel_run("foreign"), {"status": "unknown"})
            with self.assertRaises(ApiClientError):
                await client.get_run(" ")
            task = asyncio.create_task(client.start_run({"input": "wait"}))
            for _ in range(200):
                if client._active:
                    break
                await asyncio.sleep(0.01)
            self.assertEqual(
                await client.get_run("pi-session-1"),
                {"run_id": "pi-session-1", "status": "running"},
            )
            self.assertEqual(await client.cancel_run("pi-session-1"), {"status": "cancelled"})
            self.assertEqual(
                await task, {"run_id": "pi-session-1", "status": "cancelled"}
            )
            self.assertEqual((await client.get_run("pi-session-1"))["status"], "cancelled")
        self.assertIn("abort", [command["type"] for command in self.commands()])

    async def test_run_deadline_and_task_cancellation_abort_the_run(self):
        async with self.client({"records": []}, run_timeout=0.3) as client:
            with self.assertRaises(TimeoutError):
                await client.start_run({"input": "wait"})
            self.assertEqual(
                await client.get_run("pi-session-1"),
                {"run_id": "pi-session-1", "status": "cancelled"},
            )
        async with self.client({"records": [], "session_id": "pi-session-2"}) as client:
            task = asyncio.create_task(client.start_run({"input": "wait"}))
            for _ in range(200):
                if client._active:
                    break
                await asyncio.sleep(0.01)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual((await client.get_run("pi-session-2"))["status"], "cancelled")

    async def test_process_and_protocol_failures_are_typed(self):
        stderr = []
        async with self.client({"exit_on_start": 2}, on_stderr=stderr.append) as client:
            with self.assertRaises(ApiClientError) as caught:
                await client.start_run({"input": "x"})
            self.assertEqual(caught.exception.code, "transport_unavailable")
        self.assertIn(b"fatal: startup failed", b"".join(stderr))
        for case, code in (
            ({"reject_prompt": "No model selected"}, "request_failed"),
            ({"raw_state": "not json\n"}, "transport_protocol_error"),
            ({"raw_state": "{\"type\":\"response\",\"command\":\"parse\",\"success\":false,\"error\":\"x\"}\n"}, "transport_protocol_error"),
            ({"disposition": "queued"}, "transport_protocol_error"),
            ({"exit_after_prompt": 3}, "transport_unavailable"),
            ({"records": [{"type": "agent_settled"}]}, "transport_protocol_error"),
            ({"records": [{"type": "message_end", "message": {"role": "assistant", "content": [], "provider": "", "model": "m", "stopReason": "stop"}}]}, "transport_protocol_error"),
        ):
            with self.subTest(case):
                async with self.client(case) as client:
                    with self.assertRaises(ApiClientError) as caught:
                        await client.start_run({"input": "x"})
                    self.assertEqual(caught.exception.code, code)
                    self.assertNotIn("No model selected", str(caught.exception))
        async with create_runtime_client("pi", cwd="/", command="/nonexistent/pi") as client:
            with self.assertRaises(ApiClientError) as caught:
                await client.start_run({"input": "x"})
            self.assertEqual(caught.exception.code, "transport_unavailable")
        async with self.client({"raw_state": ""}, timeout=0.3) as client:
            with self.assertRaises(TimeoutError):
                await client.start_run({"input": "x"})

    async def test_extension_dialogs_are_declined(self):
        dialogs = [
            {"type": "extension_ui_request", "id": "ui-1", "method": "confirm", "title": "Allow?", "message": ""},
            {"type": "extension_ui_request", "id": "ui-2", "method": "notify", "message": "hi"},
        ]
        async with self.client({"dialogs": dialogs, "records": COMPLETED}) as client:
            self.assertEqual((await client.start_run({"input": "x"}))["status"], "completed")
        replies = [c for c in self.commands() if c["type"] == "extension_ui_response"]
        self.assertEqual(replies, [{"type": "extension_ui_response", "id": "ui-1", "cancelled": True}])

    async def test_close_aborts_in_flight_runs_and_refuses_new_runs(self):
        client = self.client({"records": []})
        task = asyncio.create_task(client.start_run({"input": "wait"}))
        for _ in range(200):
            if client._active:
                break
            await asyncio.sleep(0.01)
        await client.close()
        self.assertEqual((await task)["status"], "cancelled")
        with self.assertRaises(ApiClientError) as caught:
            await client.start_run({"input": "x"})
        self.assertEqual(caught.exception.code, "invalid_config")
        await client.close()


if __name__ == "__main__":
    unittest.main()

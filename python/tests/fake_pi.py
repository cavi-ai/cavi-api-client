"""Scripted stand-in for ``pi --mode rpc`` used by the native tests.

The scenario arrives as JSON in ``FAKE_PI_CASE``; argv, cwd, the received
commands, and selected environment variables are appended to ``FAKE_PI_LOG``.
"""

import json
import os
import sys
import time

case = json.loads(os.environ.get("FAKE_PI_CASE", "{}"))
log_path = os.environ.get("FAKE_PI_LOG")


def log(entry):
    if log_path:
        with open(log_path, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(entry) + "\n")


def send(record):
    sys.stdout.write(json.dumps(record) + "\n")
    sys.stdout.flush()


def respond(command, data=None, success=True, error=None):
    response = {"id": command.get("id"), "type": "response", "command": command["type"], "success": success}
    if data is not None:
        response["data"] = data
    if error is not None:
        response["error"] = error
    send(response)


log({"argv": sys.argv[1:], "cwd": os.getcwd(), "env": os.environ.get("FAKE_PI_ENV")})
if case.get("exit_on_start") is not None:
    sys.stderr.write("fatal: startup failed\n")
    sys.stderr.flush()
    sys.exit(case["exit_on_start"])

for line in sys.stdin:
    command = json.loads(line)
    log({"command": command})
    kind = command.get("type")
    if kind == "get_state":
        if case.get("raw_state") is not None:
            sys.stdout.write(case["raw_state"])
            sys.stdout.flush()
            continue
        respond(command, {"sessionId": case.get("session_id", "pi-session-1"), "isStreaming": False})
    elif kind == "prompt":
        if case.get("reject_prompt"):
            respond(command, success=False, error=case["reject_prompt"])
            continue
        respond(command, {"disposition": case.get("disposition", "started")})
        for record in case.get("dialogs", []):
            send(record)
        for record in case.get("records", []):
            send(record)
        if case.get("exit_after_prompt") is not None:
            sys.exit(case["exit_after_prompt"])
    elif kind == "abort":
        send({"type": "agent_settled", "aborted": True})
        respond(command)
    elif kind == "extension_ui_response":
        pass
    if case.get("hang_after") == kind:
        time.sleep(60)

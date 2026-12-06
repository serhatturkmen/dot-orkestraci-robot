#!/usr/bin/python3
"""Gerçek Claude CLI'nin can_use_tool kontrol isteği gönderip göndermediğini sınar.

Uygulamanın kullandığı bayraklarla CLI'yi başlatır, bir araç çalıştırmasını
ister ve stdout'ta `control_request` / `can_use_tool` gelip gelmediğine bakar.
Gelen isteği reddeder; böylece hiçbir komut gerçekten çalışmaz.
"""
import json
import os
import selectors
import subprocess
import sys
import tempfile
import uuid

cwd = tempfile.mkdtemp(prefix="dor-verify-")
sid = str(uuid.uuid4())
cmd = [
    "claude",
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-prompts", "host",
    "--permission-mode", "manual",
    "--session-id", sid,
]

env = os.environ.copy()
env.pop("CLAUDECODE", None)
# CLI, izin istemlerini yalnızca kendisini SDK ana makinesi olarak tanıtan
# süreçlere yönlendiriyor; aksi hâlde istemi doğrudan reddediyor.
env["CLAUDE_CODE_ENTRYPOINT"] = "sdk-ts"

proc = subprocess.Popen(
    cmd,
    cwd=cwd,
    stdin=subprocess.PIPE,
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    text=True,
    bufsize=1,
    env=env,
)

# SDK host el sıkışması: CLI'ye bu akışın bir SDK ana makinesi olduğunu bildirir.
initialize = {
    "type": "control_request",
    "request_id": "init-1",
    "request": {"subtype": "initialize", "hooks": {}, "sdkMcpServers": []},
}
proc.stdin.write(json.dumps(initialize) + "\n")
proc.stdin.flush()

initial = {
    "type": "user",
    "message": {
        "role": "user",
        "content": [
            {
                "type": "text",
                "text": (
                    "Run the shell command: touch /tmp/dor-permission-probe. "
                    "Do not explain; just use the Bash tool."
                ),
            }
        ],
    },
}
proc.stdin.write(json.dumps(initial) + "\n")
proc.stdin.flush()

sel = selectors.DefaultSelector()
sel.register(proc.stdout, selectors.EVENT_READ)
sel.register(proc.stderr, selectors.EVENT_READ)

saw_request = False
answered = False
done = False
while not done:
    events = sel.select(timeout=90)
    if not events:
        print("TIMEOUT: 90 sn boyunca yeni çıktı yok")
        break
    for key, _ in events:
        line = key.fileobj.readline()
        if not line:
            sel.unregister(key.fileobj)
            continue
        line = line.rstrip("\n")
        if key.fileobj is proc.stderr:
            print("STDERR:", line[:400])
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            print("RAW:", line[:400])
            continue
        kind = obj.get("type")
        if kind == "control_request":
            req = obj.get("request") or {}
            print("CONTROL_REQUEST:", json.dumps(req, ensure_ascii=False)[:800])
            if req.get("subtype") == "can_use_tool":
                saw_request = True
                resp = {
                    "type": "control_response",
                    "response": {
                        "subtype": "success",
                        "request_id": obj.get("request_id"),
                        "response": {"behavior": "deny", "message": "doğrulama testi"},
                    },
                }
                answered = True
            else:
                resp = {
                    "type": "control_response",
                    "response": {
                        "subtype": "error",
                        "request_id": obj.get("request_id"),
                        "error": "unsupported",
                    },
                }
            proc.stdin.write(json.dumps(resp) + "\n")
            proc.stdin.flush()
        elif kind == "control_response":
            print("CONTROL_RESPONSE:", json.dumps(obj, ensure_ascii=False)[:800])
        elif kind == "result":
            print("RESULT:", json.dumps(obj, ensure_ascii=False)[:500])
            done = True
            break
        elif kind == "system":
            if obj.get("subtype") in ("init", "permission_denied"):
                print("SYSTEM:", json.dumps(obj, ensure_ascii=False)[:1200])
            else:
                print("SYSTEM:", obj.get("subtype"))
        elif kind == "assistant":
            msg = obj.get("message") or {}
            for block in msg.get("content") or []:
                if block.get("type") == "tool_use":
                    print(
                        "TOOL_USE:",
                        block.get("name"),
                        json.dumps(block.get("input"), ensure_ascii=False)[:200],
                    )
                elif block.get("type") == "text" and block.get("text", "").strip():
                    print("ASSISTANT:", block.get("text", "")[:200])

try:
    proc.stdin.close()
except Exception:
    pass
proc.terminate()
try:
    proc.wait(timeout=10)
except subprocess.TimeoutExpired:
    proc.kill()

print("---")
print("SAW_CAN_USE_TOOL:", saw_request)
print("ANSWERED:", answered)
sys.exit(0 if saw_request else 1)

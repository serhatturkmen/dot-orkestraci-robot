#!/usr/bin/python3
"""Sahte `claude` CLI'si — ağ/oturum açma gerektirmeden uygulamayı sınamak için.

Gerçek CLI ile aynı bayrakları kabul eder, `--output-format stream-json`
çıktısını taklit eder ve geçmişin çalışması için transkript (.jsonl) yazar.

Kullanım:
    chmod +x scripts/mock-claude.py
    # Ayarlar → Claude Code → Çalıştırılabilir dosya yolu:
    #   /tam/yol/scripts/mock-claude.py
"""
import json
import os
import sys
import time
import uuid
from datetime import datetime, timezone

ARGS = sys.argv[1:]


def flag(name, default=None):
    if name in ARGS:
        i = ARGS.index(name)
        if i + 1 < len(ARGS):
            return ARGS[i + 1]
    return default


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def encode_cwd(path):
    return "".join(c if c.isalnum() and c.isascii() else "-" for c in path)


session_id = flag("--session-id") or flag("--resume") or str(uuid.uuid4())
model = flag("--model") or "mock-sonnet-4-5"
mode = flag("--permission-mode") or "acceptEdits"
input_format = flag("--input-format") or "text"
cwd = os.getcwd()


def read_message():
    """stdin'den tek bir stream-json satırı okur; kapandıysa None döner."""
    line = sys.stdin.readline()
    if not line:
        return None
    try:
        return json.loads(line)
    except json.JSONDecodeError:
        return None


def content_text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(
            block.get("text", "")
            for block in content
            if isinstance(block, dict) and block.get("type") == "text"
        )
    return ""


prompt = None
if input_format == "stream-json":
    first = read_message()
    if first:
        prompt = content_text((first.get("message") or {}).get("content"))
else:
    prompt = flag("-p")
if not prompt or prompt.startswith("-"):
    prompt = "merhaba"

reply = (
    "İsteğini aldım. Önce projeyi tarayıp ilgili dosyaları okuyorum.\n\n"
    "```bash\nrg --files | head -20\n```\n\n"
    f"Şu klasörde çalışıyorum: `{cwd}`\n\n"
    "Değişiklikleri küçük parçalar hâlinde uygulayıp sonunda testleri çalıştıracağım."
)

usage = {
    "input_tokens": 1280,
    "output_tokens": 210,
    "cache_creation_input_tokens": 0,
    "cache_read_input_tokens": 4096,
}


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def ask_permission(tool_name, tool_input, suggestions):
    """Gerçek CLI gibi `can_use_tool` kontrol isteği gönderip yanıt bekler."""
    if mode in ("bypassPermissions", "dontAsk") or input_format != "stream-json":
        return True
    request_id = "req-" + uuid.uuid4().hex[:8]
    emit(
        {
            "type": "control_request",
            "request_id": request_id,
            "request": {
                "subtype": "can_use_tool",
                "tool_name": tool_name,
                "input": tool_input,
                "permission_suggestions": suggestions,
            },
        }
    )
    message = read_message()
    if not message:
        return False
    response = (message.get("response") or {}).get("response") or {}
    return response.get("behavior") == "allow"


def write_transcript():
    root = os.environ.get("DOT_CLAUDE_PROJECTS_DIR") or os.path.join(
        os.path.expanduser("~"), ".claude", "projects"
    )
    folder = os.path.join(root, encode_cwd(cwd))
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, session_id + ".jsonl")
    base = {"sessionId": session_id, "cwd": cwd, "version": "mock", "isSidechain": False}
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(
            json.dumps(
                {
                    **base,
                    "type": "user",
                    "timestamp": now_iso(),
                    "message": {"role": "user", "content": [{"type": "text", "text": prompt}]},
                },
                ensure_ascii=False,
            )
            + "\n"
        )
        fh.write(
            json.dumps(
                {
                    **base,
                    "type": "assistant",
                    "timestamp": now_iso(),
                    "message": {
                        "role": "assistant",
                        "model": model,
                        "content": [
                            {"type": "text", "text": reply},
                            {"type": "tool_use", "name": "Bash", "input": {"command": "rg --files | head -20"}},
                        ],
                        "usage": usage,
                    },
                },
                ensure_ascii=False,
            )
            + "\n"
        )
    return path


emit({"type": "system", "subtype": "init", "model": model, "permissionMode": mode, "session_id": session_id})
time.sleep(0.25)

allowed = ask_permission(
    "Bash",
    {"command": "rg --files | head -20"},
    [
        {
            "type": "addRules",
            "rules": [{"toolName": "Bash", "ruleContent": "rg --files*"}],
            "behavior": "allow",
            "destination": "session",
        }
    ],
)
if not allowed:
    denial = "Komut için izin verilmedi; dosyaları listelemeden devam ediyorum."
    emit({"type": "assistant", "session_id": session_id,
          "message": {"role": "assistant", "model": model,
                      "content": [{"type": "text", "text": denial}], "usage": usage}})
    emit({"type": "result", "subtype": "success", "is_error": False, "result": denial,
          "session_id": session_id, "duration_ms": 120, "total_cost_usd": 0.0004, "usage": usage})
    sys.exit(0)

emit(
    {
        "type": "stream_event",
        "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": ""}},
        "session_id": session_id,
    }
)

chunks = [reply[i : i + 7] for i in range(0, len(reply), 7)]
for chunk in chunks:
    emit(
        {
            "type": "stream_event",
            "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": chunk}},
            "session_id": session_id,
        }
    )
    time.sleep(0.03)

emit(
    {
        "type": "assistant",
        "session_id": session_id,
        "message": {
            "role": "assistant",
            "model": model,
            "content": [
                {"type": "text", "text": reply},
                {"type": "tool_use", "name": "Bash", "input": {"command": "rg --files | head -20"}},
            ],
            "usage": usage,
        },
    }
)

path = write_transcript()
emit(
    {
        "type": "result",
        "subtype": "success",
        "is_error": False,
        "result": reply,
        "session_id": session_id,
        "duration_ms": 900,
        "total_cost_usd": 0.0042,
        "usage": usage,
        "transcript": path,
    }
)

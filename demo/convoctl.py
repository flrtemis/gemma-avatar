"""Agent/operator CLI for the avatar conversation relay — observe state or submit actions.

Examples:
  python3 demo/convoctl.py observe
  python3 demo/convoctl.py '{"action":"say","text":"Hello from the handler"}'
  python3 demo/convoctl.py '{"action":"gesture","gesture":"wave","duration":2.5}'
  python3 demo/convoctl.py '{"action":"gesture","gesture":"curious","duration":2.5,"mirror":true}'
  python3 demo/convoctl.py '{"action":"gaze","target":"camera","duration":2}'
  python3 demo/convoctl.py '{"action":"idle","style":"subtle"}'
  python3 demo/convoctl.py '{"action":"mood","mood":"happy"}'
  python3 demo/convoctl.py '{"action":"expression","emoji":"😊"}'

The relay is started with `bash demo/start-shared-preview.sh` (this bootstraps Bun if needed). Optional env:
  CONVO_URL  (default http://127.0.0.1:3000)
  CONVO_DIR  (default <repository>/.convo; shared with the preview server)
"""
from datetime import datetime, timezone
from pathlib import Path
import json
import os
import re
import sys
import urllib.error
import urllib.request

root = Path(__file__).resolve().parent.parent
log_path = root / "ARENA_SESSION_LOG.md"
convo_dir_value = os.environ.get("CONVO_DIR", "").strip()
convo_dir = Path(convo_dir_value) if convo_dir_value else root / ".convo"
if not convo_dir.is_absolute():
    convo_dir = root / convo_dir
key_path = convo_dir.resolve() / "key.txt"


def record_error(kind, detail):
    """Append a bounded, payload-free CLI failure record to the repo ledger."""
    detail = " ".join(str(detail).split())
    detail = re.sub(
        r"(?i)(authorization|x-convo-key|api[_-]?key|token|password|secret)(\s*[:=]\s*)\S+",
        r"\1\2[REDACTED]",
        detail,
    )[:500]
    timestamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
    entry = (
        f"\n### {timestamp} — `convoctl` failure ({kind})\n\n"
        f"- **Symptom:** {detail}\n"
        "- **Privacy:** Request payload and relay key intentionally omitted.\n"
    )
    with log_path.open("a", encoding="utf-8") as log:
        log.write(entry)


def fail(kind, message, exit_code=1):
    try:
        record_error(kind, message)
    except OSError as log_error:
        print(f"convoctl: could not append to {log_path}: {log_error}", file=sys.stderr)
    print(f"convoctl: {message}", file=sys.stderr)
    sys.exit(exit_code)


try:
    key = key_path.read_text(encoding="utf-8").strip()
except OSError:
    fail(
        "missing relay key",
        f"relay key not found at {key_path}; start the shared preview with `bash demo/start-shared-preview.sh` first",
        2,
    )

base = os.environ.get("CONVO_URL", "http://127.0.0.1:3000").strip().rstrip("/")
if not base:
    base = "http://127.0.0.1:3000"
arg = sys.argv[1] if len(sys.argv) > 1 else "observe"
headers = {"X-Convo-Key": key}
if arg == "observe":
    request = urllib.request.Request(base + "/api/convo-state", headers=headers)
else:
    try:
        action = json.loads(arg)
    except json.JSONDecodeError as exc:
        fail("invalid action JSON", f"action must be valid JSON ({exc.msg})", 2)
    if not isinstance(action, dict):
        fail("invalid action shape", "action JSON must be an object", 2)
    action.setdefault("actor", "assistant")
    headers["Content-Type"] = "application/json"
    request = urllib.request.Request(
        base + "/api/convo-action", data=json.dumps(action).encode(), headers=headers
    )

try:
    with urllib.request.urlopen(request, timeout=5) as response:
        result = json.load(response)
except urllib.error.HTTPError as exc:
    if exc.code == 403:
        message = (
            "relay rejected the key; ensure the server and CLI use the same CONVO_DIR "
            "and restart the shared preview if it was moved"
        )
        fail("HTTP 403", message)
    body = exc.read().decode("utf-8", "replace")[:500]
    fail(f"HTTP {exc.code}", body or str(exc.reason))
except (urllib.error.URLError, TimeoutError) as exc:
    reason = getattr(exc, "reason", exc)
    fail(
        "connection failure",
        f"cannot reach the configured preview API ({type(reason).__name__}: {reason}); "
        "start the shared preview with `bash demo/start-shared-preview.sh` or set CONVO_URL",
    )
except (json.JSONDecodeError, UnicodeDecodeError):
    fail("invalid API response", "preview returned a response that was not valid JSON")

print(json.dumps(result, indent=2))

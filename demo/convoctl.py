"""Agent/operator CLI for the avatar conversation relay — the Common Ground
method (cf. worldctl.py): observe state, submit validated actions.

Examples:
  python3 demo/convoctl.py observe
  python3 demo/convoctl.py '{"action":"say","text":"Hello from the handler"}'

Optional env: CONVO_URL (default http://127.0.0.1:3000).
Auth: X-Convo-Key from .convo/key.txt (runtime-key.txt pattern).
"""
from pathlib import Path
import urllib.request
import sys
import json
import os

root = Path(__file__).resolve().parent.parent
key = (root / ".convo" / "key.txt").read_text().strip()
base = os.environ.get("CONVO_URL", "http://127.0.0.1:3000")
arg = sys.argv[1] if len(sys.argv) > 1 else "observe"
if arg == "observe":
    request = urllib.request.Request(base + "/api/convo-state", headers={"X-Convo-Key": key})
else:
    action = json.loads(arg)
    action.setdefault("actor", "assistant")
    headers = {"X-Convo-Key": key, "Content-Type": "application/json"}
    request = urllib.request.Request(
        base + "/api/convo-action", data=json.dumps(action).encode(), headers=headers
    )
with urllib.request.urlopen(request) as r:
    print(json.dumps(json.load(r), indent=2))

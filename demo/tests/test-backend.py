"""Tests the REAL backend upload parsing extracted from local_s2s_launcher.py,
including the exact wire payload produced by the real JS sendUserFile()."""
import base64
import json
import logging
import os
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

logging.basicConfig(level=logging.CRITICAL)  # keep output clean
ROOT = Path(__file__).resolve().parents[2]
src = (ROOT / "local_s2s_launcher.py").read_text(encoding="utf-8")

def slice_between(a: str, b: str) -> str:
    i = src.index(a)
    j = src.index(b, i)
    return src[i:j]

ns: dict = {
    "base64": base64, "Path": Path, "Any": Any, "dataclass": dataclass,
    "logger": logging.getLogger("test"),
    # stub the ffmpeg/parakeet video helpers (unchanged code, irrelevant to text path)
    "_video_audio_to_transcript": lambda upload: "",
    "_video_to_frame_data_urls": lambda upload: [],
}
exec(slice_between("_UPLOAD_LIMITS_BYTES", "def _workspace_tmp_dir"), ns)
exec(slice_between("def _file_to_supported_parts", "def _normalize_conversation_item_create"), ns)
exec(slice_between("def _normalize_conversation_item_create", "def _patched_parse_client_event"), ns)
print("[setup] extracted REAL _DecodedUpload/_decode_upload_payload/_file_to_supported_parts/_normalize_conversation_item_create from local_s2s_launcher.py")

parts = ns["_file_to_supported_parts"]
normalize = ns["_normalize_conversation_item_create"]

pass_n = fail_n = 0
def check(name, cond, detail=""):
    global pass_n, fail_n
    if cond:
        pass_n += 1
        print(f"  ok  {name}")
    else:
        fail_n += 1
        print(f"FAIL  {name}  {detail}")

def input_file_part(name, data: bytes, mime):
    return {"type": "input_file", "filename": name,
            "file_data": base64.b64encode(data).decode("ascii"), "mime_type": mime}

# ---- text path: the frontend's NEW uploads ----
out = parts(input_file_part("notes.txt", b"Hello world", "text/plain"))
check("text/plain .txt -> contents delivered to model",
      out == [{"type": "input_text", "text": "User uploaded file 'notes.txt'. File contents:\nHello world"}], repr(out))

out = parts(input_file_part("README.md", b"# Title", "text/plain"))  # our empty-MIME fallback
check("fallback text/plain .md -> contents delivered",
      out and out[0]["type"] == "input_text" and out[0]["text"].endswith("# Title"), repr(out))

out = parts({"type": "input_file", "filename": "unpadded.txt", "mime_type": "text/plain", "file_data": "QUI"})
check("valid unpadded base64 is normalized before strict decoding",
      out and out[0]["type"] == "input_text" and out[0]["text"].endswith("\nAB"), repr(out))

out = parts(input_file_part("too-large.txt", b"x" * (1024 * 1024 + 1), "text/plain"))
check("server rejects text uploads above 1 MiB before processing",
      out and out[0]["type"] == "input_text" and "text file exceeds the 1 MiB limit" in out[0]["text"], repr(out))

out = parts(input_file_part("data.json", b'{"a": 1}', "application/json"))  # accepted via ext
check("application/json .json -> contents delivered via extension",
      out and out[0]["type"] == "input_text" and out[0]["text"].endswith('{"a": 1}'), repr(out))

big = "x" * 20000
out = parts(input_file_part("big.txt", big.encode(), "text/plain"))
check("20KB text truncated at 16000 chars + [truncated] marker",
      out and len(out[0]["text"]) < 20100 and out[0]["text"].endswith("\n\n[truncated]"), f"len={len(out[0]['text']) if out else 0}")

out = parts(input_file_part("weird.txt", b"\xff\xfe binary junk", "text/plain"))
check("invalid UTF-8 degrades gracefully (replacement chars, no crash)",
      out and out[0]["type"] == "input_text", repr(out))

# ---- unchanged paths (regression) ----
png = base64.b64encode(b"\x89PNGfake").decode()
out = parts(input_file_part("pic.png", b"\x89PNGfake", "image/png"))
check("image/png -> input_image data URL (unchanged)",
      out and out[0]["type"] == "input_image" and out[0]["image_url"] == f"data:image/png;base64,{png}", repr(out))

out = parts(input_file_part("archive.zip", b"PK", "application/zip"))
check("unsupported binary type is rejected without processing contents",
      out and out[0]["type"] == "input_text" and "Upload rejected" in out[0]["text"] and "2 bytes" not in out[0]["text"], repr(out))

out = parts(input_file_part("clip.mp4", b"\x00\x00\x00\x18ftyp", "video/mp4"))
check("video branch still routes (stubbed decoder -> graceful notice)",
      out and out[0]["type"] == "input_text" and "could not be decoded" in out[0]["text"], repr(out))

out = parts({"type": "input_file", "filename": "x.txt"})  # no file_data
check("missing file_data -> empty parts, no crash", out == [], repr(out))

# ---- END-TO-END: real JS sendUserFile payload -> real Python normalizer ----
temp_root = Path(os.environ.get("GEMMA_TEST_TMPDIR") or tempfile.gettempdir())
payload = json.loads((temp_root / "gemma-tests" / "ws_payload.json").read_text(encoding="utf-8"))
original = json.loads(json.dumps(payload))  # deep copy
out = normalize(payload)
content = out["item"]["content"]
check("E2E real wire payload (sendUserFile) -> model sees file contents as input_text",
      content[0]["type"] == "input_text" and content[0]["text"] ==
      "User uploaded file 'notes.txt'. File contents:\nABC",  # "QUJD" base64 -> "ABC"
      repr(content))
check("normalizer is pure (original message untouched)",
      payload == original and payload["item"]["content"][0]["type"] == "input_file")

# pass-through: text parts and non-user items untouched
msg = {"type": "conversation.item.create", "item": {"type": "message", "role": "user",
       "content": [{"type": "input_text", "text": "hi"}]}}
check("plain input_text parts pass through unchanged", normalize(msg) == msg)
other = {"type": "response.create"}
check("non conversation.item.create events pass through unchanged", normalize(other) == other)
mixed = {"type": "conversation.item.create", "item": {"type": "message", "role": "user",
         "content": [{"type": "input_text", "text": "look:"},
                     {"type": "input_file", "filename": "a.txt", "file_data": base64.b64encode(b"Z").decode(), "mime_type": "text/plain"}]}}
out = normalize(mixed)
check("mixed content: text kept, file expanded to contents",
      out["item"]["content"][0] == {"type": "input_text", "text": "look:"}
      and out["item"]["content"][1]["text"].endswith("\nZ"), repr(out["item"]["content"]))

print(f"\nBackend tests: {pass_n} passed, {fail_n} failed")
sys.exit(1 if fail_n else 0)

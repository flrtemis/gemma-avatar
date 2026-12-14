#!/usr/bin/env python3

import base64
import json
import logging
import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import torch
from nano_parakeet import from_pretrained as load_nano_parakeet

from speech_to_speech.LLM.base_openai_compatible_language_model import BaseOpenAICompatibleHandler
from speech_to_speech.api.openai_realtime.service import RealtimeService


logger = logging.getLogger("local_s2s_launcher")
_VIDEO_AUDIO_STT_MODEL = None
_VIDEO_AUDIO_STT_UNAVAILABLE = False


_ORIGINAL_SETUP = BaseOpenAICompatibleHandler.setup


def _patched_setup(self, *args, **kwargs):
    kwargs.setdefault("request_timeout_s", float(os.environ.get("LOCAL_LLM_REQUEST_TIMEOUT_S", "300")))
    return _ORIGINAL_SETUP(self, *args, **kwargs)


BaseOpenAICompatibleHandler.setup = _patched_setup


_ORIGINAL_PARSE_CLIENT_EVENT = RealtimeService.parse_client_event


_UPLOAD_LIMITS_BYTES = {"text": 1 * 1024 * 1024, "image": 25 * 1024 * 1024, "video": 64 * 1024 * 1024}
_TEXT_UPLOAD_EXTS = {".txt", ".md", ".py", ".js", ".ts", ".tsx", ".jsx", ".json", ".yaml", ".yml", ".csv", ".html", ".css", ".sh"}
_BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"


class _UploadValidationError(ValueError):
    """A supported upload failed its server-side type/size policy."""


@dataclass
class _DecodedUpload:
    filename: str
    mime_type: str
    data: bytes


def _classify_upload(filename: str, mime_type: str) -> str | None:
    mime = mime_type.lower()
    if mime.startswith("image/"):
        return "image"
    if mime.startswith("video/"):
        return "video"
    if mime.startswith("text/") or Path(filename).suffix.lower() in _TEXT_UPLOAD_EXTS:
        return "text"
    return None


def _base64_payload(file_data: str) -> str | None:
    payload = file_data
    if payload.startswith("data:"):
        header, separator, payload = payload.partition(",")
        if not separator or not header.lower().endswith(";base64"):
            return None
    if not payload:
        return None
    padding = len(payload) - len(payload.rstrip("="))
    if padding > 2:
        return None
    body = payload[:-padding] if padding else payload
    if "=" in body or any(char not in _BASE64_ALPHABET for char in body):
        return None
    if padding and (len(payload) % 4 != 0 or (padding == 1 and len(body) % 4 != 3) or (padding == 2 and len(body) % 4 != 2)):
        return None
    if not padding and len(payload) % 4 == 1:
        return None
    return payload


def _decode_upload_payload(part: dict[str, Any]) -> _DecodedUpload | None:
    filename = str(part.get("filename") or "upload")
    mime_type = str(part.get("mime_type") or "application/octet-stream")
    if len(filename) > 512 or len(mime_type) > 256:
        raise _UploadValidationError("upload metadata exceeds the supported limit")
    kind = _classify_upload(filename, mime_type)
    if kind is None:
        raise _UploadValidationError("unsupported file type")
    raw = part.get("file_data")
    if not isinstance(raw, str) or not raw:
        return None
    encoded = _base64_payload(raw)
    if encoded is None:
        return None
    padding = len(encoded) - len(encoded.rstrip("="))
    decoded_size = (len(encoded) * 3) // 4 - padding
    limit = _UPLOAD_LIMITS_BYTES[kind]
    if decoded_size > limit:
        raise _UploadValidationError(f"{kind} file exceeds the {limit // (1024 * 1024)} MiB limit")
    try:
        normalized = encoded + ("=" * ((-len(encoded)) % 4))
        data = base64.b64decode(normalized, validate=True)
    except Exception:
        return None
    return _DecodedUpload(filename=filename, mime_type=mime_type, data=data)


def _workspace_tmp_dir() -> Path:
    root = Path(__file__).resolve().parent / ".runtime-tmp"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _video_audio_stt_model_candidates() -> list[str]:
    candidates: list[str] = []

    explicit = os.environ.get("VIDEO_AUDIO_STT_MODEL_NAME", "").strip()
    if explicit:
        candidates.append(explicit)

    extra = os.environ.get("VIDEO_AUDIO_STT_MODEL_CANDIDATES", "").strip()
    if extra:
        candidates.extend([x.strip() for x in extra.split(",") if x.strip()])

    # Match the STT handler default first (offline cache is likely already warm).
    candidates.extend([
        "nvidia/parakeet-tdt-0.6b-v3",
        "nvidia/parakeet-tdt-1.1b",
    ])

    deduped: list[str] = []
    seen = set()
    for name in candidates:
        if name not in seen:
            seen.add(name)
            deduped.append(name)
    return deduped


def _load_video_audio_stt_model():
    global _VIDEO_AUDIO_STT_MODEL
    global _VIDEO_AUDIO_STT_UNAVAILABLE
    if _VIDEO_AUDIO_STT_MODEL is not None:
        return _VIDEO_AUDIO_STT_MODEL
    if _VIDEO_AUDIO_STT_UNAVAILABLE:
        return None

    device = os.environ.get("VIDEO_AUDIO_STT_DEVICE", "cuda" if torch.cuda.is_available() else "cpu")
    for candidate_index, model_name in enumerate(_video_audio_stt_model_candidates(), 1):
        try:
            logger.info("loading video-audio STT model candidate=%d device=%s", candidate_index, device)
            _VIDEO_AUDIO_STT_MODEL = load_nano_parakeet(model_name=model_name, device=device)
            logger.info("video-audio STT model ready")
            return _VIDEO_AUDIO_STT_MODEL
        except Exception as exc:
            logger.warning("video-audio STT model load failed: candidate=%d error_type=%s", candidate_index, type(exc).__name__)

    _VIDEO_AUDIO_STT_UNAVAILABLE = True
    logger.warning("video-audio STT unavailable: no candidate model could be loaded from local cache")
    return _VIDEO_AUDIO_STT_MODEL


def _video_to_frame_data_urls(upload: _DecodedUpload) -> list[str]:
    tmp_root = _workspace_tmp_dir()
    safe_name = Path(upload.filename).name or "upload_video"
    stem = Path(safe_name).stem or "upload_video"
    ext = Path(safe_name).suffix or ".bin"
    in_path = tmp_root / f"{stem}{ext}"
    in_path.write_bytes(upload.data)

    # Extract every decodable frame, in order, as scaled JPEGs.
    frame_pattern = tmp_root / f"{stem}_frame_%06d.jpg"
    extract_all = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(in_path),
            "-vsync",
            "0",
            "-vf",
            "scale='if(gt(iw,ih),1024,-2)':'if(gt(ih,iw),1024,-2)'",
            str(frame_pattern),
        ],
        check=False,
        capture_output=True,
    )
    if extract_all.returncode != 0:
        return []

    frame_files = sorted(tmp_root.glob(f"{stem}_frame_*.jpg"))
    out_urls: list[str] = []
    for frame_path in frame_files:
        jpg_b64 = base64.b64encode(frame_path.read_bytes()).decode("ascii")
        out_urls.append(f"data:image/jpeg;base64,{jpg_b64}")

    return out_urls


def _video_audio_to_transcript(upload: _DecodedUpload) -> str:
    tmp_root = _workspace_tmp_dir()
    safe_name = Path(upload.filename).name or "upload_video"
    stem = Path(safe_name).stem or "upload_video"
    in_path = tmp_root / f"{stem}.bin"
    wav_path = tmp_root / f"{stem}_audio.wav"
    in_path.write_bytes(upload.data)

    extract = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(in_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-f",
            "wav",
            str(wav_path),
        ],
        check=False,
        capture_output=True,
    )
    if extract.returncode != 0 or not wav_path.exists() or wav_path.stat().st_size == 0:
        logger.info("video audio extraction failed")
        return ""

    try:
        model = _load_video_audio_stt_model()
        result = model.transcribe(str(wav_path))
        if hasattr(result, "text"):
            text = str(result.text or "").strip()
        else:
            text = str(result or "").strip()
        logger.info("video audio transcribed: chars=%d", len(text))
        return text
    except Exception as exc:
        logger.warning("video audio transcription failed: error_type=%s", type(exc).__name__)
        return ""


def _file_to_supported_parts(part: dict[str, Any]) -> list[dict[str, Any]]:
    try:
        upload = _decode_upload_payload(part)
    except _UploadValidationError as exc:
        logger.warning("upload rejected: %s", exc)
        return [{"type": "input_text", "text": f"Upload rejected by the local server: {exc}. No file contents were processed."}]
    if upload is None:
        logger.warning("upload parse failed: missing or invalid file_data")
        return []

    name = upload.filename
    kind = _classify_upload(name, upload.mime_type)
    logger.info("upload received: type=%s bytes=%d", kind, len(upload.data))

    if kind == "image":
        b64 = base64.b64encode(upload.data).decode("ascii")
        return [{"type": "input_image", "image_url": f"data:{upload.mime_type};base64,{b64}"}]

    if kind == "video":
        transcript = _video_audio_to_transcript(upload)
        frames = _video_to_frame_data_urls(upload)
        logger.info(
            "video upload processed: frames=%d transcript_chars=%d",
            len(frames),
            len(transcript),
        )
        if not frames:
            return [
                {
                    "type": "input_text",
                    "text": f"Uploaded video file '{name}' could not be decoded into frames by the local backend.",
                }
            ]
        frame_count = len(frames)
        header = (
            f"User uploaded video file '{name}'. Every decodable frame was extracted and attached below in order."
            + f" Exactly {frame_count} frames were extracted from this video."
            + (f" The audio track was transcribed as: {transcript}" if transcript else "")
            + " If asked how many frames were analyzed, answer with this exact sampled-frame count."
        )

        parts: list[dict[str, Any]] = [{"type": "input_text", "text": header}]
        for idx, url in enumerate(frames, 1):
            parts.append({"type": "input_text", "text": f"Frame {idx} of {frame_count}."})
            parts.append({"type": "input_image", "image_url": url})
        return parts

    # For text-like files, provide the file contents directly to the model.
    if kind == "text":
        text = upload.data.decode("utf-8", errors="replace")
        snippet = text if len(text) <= 16000 else f"{text[:16000]}\n\n[truncated]"
        return [
            {
                "type": "input_text",
                "text": f"User uploaded file '{name}'. File contents:\n{snippet}",
            }
        ]

    return [
        {
            "type": "input_text",
            "text": f"User uploaded file '{name}' ({upload.mime_type}, {len(upload.data)} bytes).",
        }
    ]


def _normalize_conversation_item_create(raw: dict[str, Any]) -> dict[str, Any]:
    if raw.get("type") != "conversation.item.create":
        return raw
    item = raw.get("item")
    if not isinstance(item, dict):
        return raw
    if item.get("type") != "message" or item.get("role") != "user":
        return raw
    content = item.get("content")
    if not isinstance(content, list):
        return raw

    normalized: list[dict[str, Any]] = []
    changed = False
    for part in content:
        if not isinstance(part, dict):
            continue
        if part.get("type") == "input_file":
            normalized.extend(_file_to_supported_parts(part))
            changed = True
        else:
            normalized.append(part)

    if not changed:
        return raw

    patched = dict(raw)
    patched_item = dict(item)
    patched_item["content"] = normalized
    patched["item"] = patched_item
    return patched


def _patched_parse_client_event(self: RealtimeService, raw: dict[str, Any]):
    if isinstance(raw, dict):
        raw = _normalize_conversation_item_create(raw)
    return _ORIGINAL_PARSE_CLIENT_EVENT(self, raw)


RealtimeService.parse_client_event = _patched_parse_client_event


def _patch_qwen3_gguf_paths() -> None:
    talker_path = os.environ.get("QWEN3_GGUF_TALKER_PATH", "").strip()
    codec_path = os.environ.get("QWEN3_GGUF_CODEC_PATH", "").strip()
    if not talker_path or not codec_path:
        return

    talker = Path(talker_path)
    codec = Path(codec_path)
    if not talker.is_file() or not codec.is_file():
        return

    from qwentts_cpp import models as qwentts_models

    def _resolve_local_gguf_paths(model_id: str, **_kwargs):
        return talker, codec

    qwentts_models.resolve_gguf_paths = _resolve_local_gguf_paths


_patch_qwen3_gguf_paths()


# ── Optional XTTS-v2 (Coqui) TTS engine ──────────────────────────────
#
# The upstream `speech-to-speech` package only knows chatTTS/facebookMMS/
# pocket/kokoro/qwen3. We add `--tts xtts` (or GEMMA_TTS_ENGINE=xtts) on top
# without touching the installed package:
#
#   1. translate `--tts xtts` / `--xtts-*` CLI options into environment vars
#      (argparse would reject them otherwise),
#   2. patch `parse_arguments` so the module kwargs report tts="xtts",
#   3. patch `get_tts_handler` to build our XttsTTSHandler for that engine.
#
# Everything else (VAD, STT, LLM, realtime websocket, avatar frontend) is
# unchanged, and audio still leaves the TTS stage as PCM16 @ 16 kHz.

from xtts_engine import XTTS_TTS_ALIASES, normalize_engine, strip_xtts_argv


def _pipeline_shared_state(candidates: list[Any]) -> tuple[Any, Any]:
    """Extract per-pipeline cancel_scope/speculative_turns injected by the s2s server."""
    from speech_to_speech.arguments_classes.qwen3_tts_arguments import Qwen3TTSHandlerArguments

    for candidate in candidates:
        if isinstance(candidate, Qwen3TTSHandlerArguments):
            return (
                getattr(candidate, "cancel_scope", None),
                getattr(candidate, "speculative_turns", None),
            )
    return None, None


def _patch_xtts_support() -> None:
    from speech_to_speech import s2s_pipeline as s2s

    requested_engine = os.environ.get("GEMMA_TTS_ENGINE", "").strip().lower()
    if requested_engine in XTTS_TTS_ALIASES:
        os.environ["GEMMA_TTS_ENGINE"] = "xtts"

    original_parse_arguments = s2s.parse_arguments

    def _patched_parse_arguments():
        sys.argv = strip_xtts_argv(list(sys.argv))
        parsed = original_parse_arguments()
        engine = normalize_engine(os.environ.get("GEMMA_TTS_ENGINE", "") or getattr(parsed.module_kwargs, "tts", ""))
        if engine == "xtts":
            os.environ["GEMMA_TTS_ENGINE"] = "xtts"
            parsed.module_kwargs.tts = "xtts"
            logger.info(
                "TTS engine: xtts | voice directory configured: %s | explicit speaker file configured: %s",
                bool(os.environ.get("XTTS_VOICE_DIR", "").strip()),
                bool(os.environ.get("XTTS_SPEAKER_WAV", "").strip()),
            )
        return parsed

    s2s.parse_arguments = _patched_parse_arguments

    original_get_tts_handler = s2s.get_tts_handler

    def _patched_get_tts_handler(
        module_kwargs,
        stop_event,
        lm_response_queue,
        send_audio_chunks_queue,
        should_listen,
        *args: Any,
        **kwargs: Any,
    ):
        engine = normalize_engine(str(getattr(module_kwargs, "tts", "") or ""))
        if engine != "xtts":
            # `--local_mac_optimal_settings` (or a JSON args file) can rewrite
            # module_kwargs.tts, so honour GEMMA_TTS_ENGINE as a fallback.
            engine = normalize_engine(os.environ.get("GEMMA_TTS_ENGINE", ""))
        if engine != "xtts":
            return original_get_tts_handler(
                module_kwargs,
                stop_event,
                lm_response_queue,
                send_audio_chunks_queue,
                should_listen,
                *args,
                **kwargs,
            )

        from xtts_engine import setup_kwargs_from_env
        from xtts_tts_handler import XttsTTSHandler

        setup_kwargs = setup_kwargs_from_env()
        cancel_scope, speculative_turns = _pipeline_shared_state([*args, *kwargs.values()])
        setup_kwargs["cancel_scope"] = cancel_scope
        setup_kwargs["speculative_turns"] = speculative_turns

        logger.info("Building XTTS TTS handler")
        return XttsTTSHandler(
            stop_event,
            queue_in=lm_response_queue,
            queue_out=send_audio_chunks_queue,
            setup_args=(should_listen,),
            setup_kwargs=setup_kwargs,
        )

    s2s.get_tts_handler = _patched_get_tts_handler
    logger.debug("XTTS TTS support patched into speech_to_speech.s2s_pipeline")


if __name__ == "__main__":
    _patch_xtts_support()

    from speech_to_speech.s2s_pipeline import main

    sys.exit(main())
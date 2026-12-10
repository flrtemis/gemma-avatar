#!/usr/bin/env bash
# Additive entry point: original application files remain untouched.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
: "${MYVOICE_URL:?Set MYVOICE_URL to the Windows bridge URL}"
: "${MYVOICE_TOKEN_FILE:?Set MYVOICE_TOKEN_FILE to the shared token file}"
export MYVOICE_URL MYVOICE_TOKEN_FILE
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 HF_DATASETS_OFFLINE=1
export LOCAL_LLM_REQUEST_TIMEOUT_S="${LOCAL_LLM_REQUEST_TIMEOUT_S:-300}"
export OLLAMA_MODEL="${OLLAMA_MODEL:-levy52/Qwen3.6-abliterated:35b}"
PY="${VENV_PATH:-$HOME/venvs/gemma-avatar-s2s}/bin/python"
"$PY" -c 'import speech_to_speech, numpy, scipy'
pids=()
cleanup() { for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done; }
trap cleanup EXIT
trap 'exit 130' INT TERM
bash ./start-ollama.sh & pids+=("$!")
"$PY" ./voice-bridge/wsl_launcher.py \
  --mode realtime --thresh 0.6 --stt parakeet-tdt \
  --llm_backend chat-completions --tts qwen3 \
  --model_name "$OLLAMA_MODEL" --chat_size 30 \
  --responses_api_base_url "${OLLAMA_URL:-http://127.0.0.1:11434/v1}" \
  --responses_api_api_key ollama --responses_api_reasoning_effort none \
  --responses_api_stream --enable_live_transcription & pids+=("$!")
bash ./start-avatar-frontend.sh & pids+=("$!")
# Any service exit stops only processes launched by this script.
wait -n "${pids[@]}"

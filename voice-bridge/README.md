# Existing Windows speak.py → existing WSL Gemma Avatar

Additive experimental adapter for speech-to-speech 0.2.11. No changes to your
existing launchers, speak.py, model, frontend, or Python packages. The Windows
process imports your trusted local speak.py and keeps its Voice loaded. WSL
receives mono WAV, resamples to PCM16 at 16 kHz, and uses normal avatar playback.
The browser never connects to Windows directly.

## Install just this folder in the old checkout

In WSL, with the old stack stopped:

```bash
cd ~/gemma-avatar
git fetch origin arena/264276cc-gemma-avatar
# Downloads only the new folder; does not switch branches or update old files.
# If voice-bridge already exists, back it up before extracting.
git archive FETCH_HEAD voice-bridge | tar -x
```

## Windows PowerShell: create a shared secret once

```powershell
$tokenFile = "$env:USERPROFILE\forge\voices\bridge-token.txt"
if (!(Test-Path $tokenFile)) {
  $bytes = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  [IO.File]::WriteAllText($tokenFile, [Convert]::ToBase64String($bytes))
  $rng.Dispose()
}
```

Keep this file private; don't paste its contents into chat. It is separate from
voice model files. Both Windows and WSL read the same file.

## Windows PowerShell: start your existing voice engine

The new server file lives in WSL; Windows Python accesses it using the WSL share.
List your distribution name with `wsl -l -q`; substitute it for `Ubuntu` below
if needed (for example `Ubuntu-24.04`).

```powershell
& "C:\Users\YourName\Desktop\forge\.venv\Scripts\python.exe" `
  "\\wsl.localhost\Ubuntu\home\YourName\gemma-avatar\voice-bridge\windows_server.py" `
  --speak "C:\Users\YourName\Desktop\forge\use-my-voice\speak.py" `
  --voice "C:\Users\YourName\forge\voices\my-voice" `
  --token-file "$env:USERPROFILE\forge\voices\bridge-token.txt" `
  --host 0.0.0.0
```

Wait for `Voice bridge ready`. Close the clipboard reader during testing to
avoid loading a second copy of the model. This adds no XTTS dependencies to WSL.
The server binds all Windows interfaces for WSL NAT access: restrict Windows
Firewall inbound TCP 9876 to WSL's virtual adapter/subnet, not public networks.
Traffic is authenticated but not encrypted; use only on your trusted local host.
Do not port-forward it or expose it to the Internet.

## WSL: start the avatar with your voice

```bash
cd ~/gemma-avatar
export MYVOICE_URL="http://$(ip route show default | awk '{print $3; exit}'):9876"
export MYVOICE_TOKEN_FILE="/mnt/c/Users/YourName/forge/voices/bridge-token.txt"
OLLAMA_MODEL="levy52/Qwen3.6-abliterated:35b" \
PATH="$HOME/.bun/bin:$PATH" bash voice-bridge/run-wsl.sh
```

For WSL mirrored networking use `MYVOICE_URL=http://127.0.0.1:9876` instead.
If connection fails, check the Windows firewall and host address; do not disable
firewall protections globally. Open http://localhost:3000 as before. Startup
should print `TTS: existing Windows speak.py voice bridge`. The CLI still says
`--tts qwen3` only to satisfy the upstream parser; the wrapper replaces the
handler factory before the original launcher runs, so it does not load Qwen TTS.

Stop with Ctrl+C. Return to the unchanged old setup with `./run-all-local.sh`.
Remove voice-bridge to remove the integration; no original file restore needed.

## Limits / verification

This first adapter buffers a complete sentence/request before returning WAV;
it is not streaming XTTS. In-flight Windows synthesis cannot be interrupted by
WSL; normal pipeline audio cancellation depends on the installed pipeline's
cancellation support. Settings voice selection does not change this model.
Default speak.py speed/temperature are used, not the batch menu's saved settings.
Large simultaneous LLM/XTTS allocations may exhaust GPU memory. You can pass
`--device cpu` to the Windows server to test at lower speed.

No Windows/GPU end-to-end test has been run in Arena. Verify locally before
relying on this adapter. Offline tests exercise authenticated HTTP synthesis
with a fake Voice and the WAV resampling path, not your actual checkpoint.

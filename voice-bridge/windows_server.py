#!/usr/bin/env python3
"""Serve an existing speak.py Voice instance; no clipboard or speaker playback."""
import argparse
import hmac
import importlib.util
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--speak', required=True)
    p.add_argument('--voice', required=True)
    p.add_argument('--token-file', required=True)
    p.add_argument('--host', default='127.0.0.1')
    p.add_argument('--port', type=int, default=9876)
    p.add_argument('--device', default='auto', choices=['auto', 'cuda', 'cpu'])
    args = p.parse_args()
    token = Path(args.token_file).read_text().strip()
    if len(token) < 32:
        p.error('token file must contain at least 32 characters')
    spec = importlib.util.spec_from_file_location('existing_speak', args.speak)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    voice_spec = module.find_voice(args.voice)
    module.check_voice(voice_spec)
    voice = module.Voice(voice_spec, device=args.device)
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass  # Never log text, headers, or model contents.

        def do_POST(self):
            if self.path != '/synthesize':
                self.send_error(404)
                return
            if not hmac.compare_digest(self.headers.get('Authorization', ''), 'Bearer ' + token):
                self.send_error(401)
                return
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 65536:
                    raise ValueError()
                data = json.loads(self.rfile.read(length))
                text = data['text']
                if not isinstance(text, str) or not text.strip() or len(text) > 4000:
                    raise ValueError()
                language = data.get('language', 'en')
                if language not in (voice.model.config.languages or ['en']):
                    language = 'en'
            except (ValueError, KeyError, TypeError):
                self.send_error(400, 'Invalid synthesis request')
                return
            try:
                with lock:
                    import io
                    import wave
                    frames = []
                    rate = None
                    for chunk in module.split_sentences(text):
                        wav = voice.say(chunk, lang=language)
                        with wave.open(io.BytesIO(wav), 'rb') as source:
                            if source.getnchannels() != 1 or source.getsampwidth() != 2:
                                raise ValueError('unsupported audio')
                            if rate is not None and rate != source.getframerate():
                                raise ValueError('inconsistent rate')
                            rate = source.getframerate()
                            frames.append(source.readframes(source.getnframes()))
                    out = io.BytesIO()
                    with wave.open(out, 'wb') as target:
                        target.setnchannels(1)
                        target.setsampwidth(2)
                        target.setframerate(rate or 24000)
                        target.writeframes(b''.join(frames))
                    audio = out.getvalue()
                self.send_response(200)
                self.send_header('Content-Type', 'audio/wav')
                self.send_header('Content-Length', str(len(audio)))
                self.end_headers()
                self.wfile.write(audio)
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception:
                self.send_error(500, 'Synthesis failed; check Windows model environment')

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f'Voice bridge ready on {args.host}:{args.port}; model stays loaded.', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()

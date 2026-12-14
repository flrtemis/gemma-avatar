#!/usr/bin/env python3
"""Wrap the user's unchanged local_s2s_launcher.py with a Windows TTS adapter."""
import io
import json
import os
from pathlib import Path
import runpy
import sys
import wave
from urllib.request import Request, urlopen


def fetch_audio(text, language):
    import numpy as np
    from scipy.signal import resample_poly
    from math import gcd
    token = Path(os.environ['MYVOICE_TOKEN_FILE']).read_text().strip()
    url = os.environ['MYVOICE_URL'].rstrip('/') + '/synthesize'
    request = Request(url, data=json.dumps({'text': text, 'language': language or 'en'}).encode(),
                      headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
    with urlopen(request, timeout=180) as response:
        blob = response.read(32 * 1024 * 1024 + 1)
    if len(blob) > 32 * 1024 * 1024:
        raise ValueError('Voice response too large')
    with wave.open(io.BytesIO(blob), 'rb') as source:
        if source.getnchannels() != 1 or source.getsampwidth() != 2:
            raise ValueError('Expected mono PCM16 WAV')
        rate = source.getframerate()
        samples = np.frombuffer(source.readframes(source.getnframes()), dtype='<i2').astype(np.float32)
    factor = gcd(rate, 16000)
    samples = resample_poly(samples, 16000 // factor, rate // factor)
    return np.clip(np.rint(samples), -32768, 32767).astype(np.int16)


def main():
    from speech_to_speech import s2s_pipeline as pipeline
    from speech_to_speech.baseHandler import BaseHandler
    from speech_to_speech.pipeline.messages import EndOfResponse, AUDIO_RESPONSE_DONE

    class WindowsVoiceHandler(BaseHandler):
        def setup(self, should_listen, cancel_scope=None, speculative_turns=None):
            self.should_listen = should_listen
            self.cancel_scope = cancel_scope
            self.speculative_turns = speculative_turns
            # Validate configuration before loading the other pipeline stages.
            os.environ['MYVOICE_URL']
            Path(os.environ['MYVOICE_TOKEN_FILE']).read_text()

        def process(self, item):
            tracker = self.speculative_turns
            if tracker and not tracker.is_latest_after_reopen_grace(item.turn_id, item.turn_revision):
                return
            generation = self.cancel_scope.generation if self.cancel_scope else None
            if isinstance(item, EndOfResponse):
                yield AUDIO_RESPONSE_DONE
                return
            if not item.text.strip():
                return
            if tracker:
                tracker.commit(item.turn_id, item.turn_revision)
            audio = fetch_audio(item.text, item.language_code)
            for offset in range(0, len(audio), 512):
                if self.stop_event.is_set() or (self.cancel_scope and self.cancel_scope.is_stale(generation)):
                    return
                yield audio[offset:offset + 512]

    def get_handler(module_kwargs, stop_event, lm_response_queue,
                    send_audio_chunks_queue, should_listen, *args, **kwargs):
        print('TTS: existing Windows speak.py voice bridge', flush=True)
        shared = {}
        for settings in [*args, *kwargs.values()]:
            for key in ('cancel_scope', 'speculative_turns'):
                value = getattr(settings, key, None)
                if value is not None:
                    shared[key] = value
        return WindowsVoiceHandler(stop_event, queue_in=lm_response_queue,
                                   queue_out=send_audio_chunks_queue,
                                   setup_args=(should_listen,), setup_kwargs=shared)

    pipeline.get_tts_handler = get_handler
    original = Path(os.environ.get('MYVOICE_ORIGINAL_LAUNCHER', 'local_s2s_launcher.py')).resolve()
    sys.path.insert(0, str(original.parent))
    runpy.run_path(str(original), run_name='__main__')


if __name__ == '__main__':
    main()

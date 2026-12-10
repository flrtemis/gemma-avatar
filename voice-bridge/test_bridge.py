"""Offline contract test; no XTTS, GPU, or user files needed."""
import importlib.util
import io
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import wave

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('client', HERE / 'wsl_launcher.py')
client = importlib.util.module_from_spec(spec)
spec.loader.exec_module(client)


class BridgeTest(unittest.TestCase):
    def test_http_and_resampling(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'key').write_text('a' * 48)
            (root / 'speak.py').write_text('''
import io, wave
from types import SimpleNamespace
def find_voice(path): return {}
def check_voice(spec): pass
def split_sentences(text): return [text]
class Voice:
    def __init__(self, *a, **kw):
        self.model = SimpleNamespace(config=SimpleNamespace(languages=['en']))
    def say(self, text, lang='en'):
        out = io.BytesIO()
        with wave.open(out, 'wb') as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000)
            w.writeframes(b'\\x00\\x10' * 24000)
        return out.getvalue()
''')
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0))
                port = sock.getsockname()[1]
            process = subprocess.Popen([sys.executable, str(HERE / 'windows_server.py'),
                '--speak', str(root / 'speak.py'), '--voice', folder,
                '--token-file', str(root / 'key'), '--port', str(port)],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            previous = dict(os.environ)
            try:
                url = f'http://127.0.0.1:{port}'
                deadline = time.monotonic() + 10
                while True:
                    try:
                        with socket.create_connection(('127.0.0.1', port), timeout=.2):
                            break
                    except OSError:
                        if time.monotonic() > deadline:
                            self.fail('test server failed to start')
                        time.sleep(.05)
                os.environ['MYVOICE_URL'] = url
                os.environ['MYVOICE_TOKEN_FILE'] = str(root / 'key')
                audio = client.fetch_audio('test fixture', 'en')
                self.assertEqual(len(audio), 16000)
                self.assertEqual(str(audio.dtype), 'int16')
                for payload, token, code in [(b'{}', '', 401), (b'{}', 'a'*48, 400)]:
                    request = Request(url + '/synthesize', data=payload,
                        headers={'Authorization': 'Bearer ' + token})
                    with self.assertRaises(HTTPError) as caught:
                        urlopen(request, timeout=2)
                    self.assertEqual(caught.exception.code, code)
            finally:
                os.environ.clear()
                os.environ.update(previous)
                process.terminate()
                process.communicate(timeout=5)


if __name__ == '__main__':
    unittest.main()

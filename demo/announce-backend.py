"""Keep a compatible realtime backend discoverable by an avatar router.

BACKEND_ROUTER_KEY must match the router's environment (keep it secret).
Example: python3 demo/announce-backend.py --router http://localhost:3000 \
    --id local --realtime-url ws://localhost:8765/v1/realtime
The URL must be reachable FROM THE ROUTER, not necessarily from the browser.
"""
import argparse
import json
import os
import time
import urllib.request

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--router', required=True)
parser.add_argument('--id', required=True)
parser.add_argument('--realtime-url', required=True)
parser.add_argument('--demo-voice', action='store_true', help='Only for a text/mock backend needing browser speech')
args = parser.parse_args()
key = os.environ.get('BACKEND_ROUTER_KEY', '')
if not key:
    parser.error('BACKEND_ROUTER_KEY is required')
body = json.dumps(dict(id=args.id, realtimeUrl=args.realtime_url,
                       demoVoice=args.demo_voice, ttlSeconds=60)).encode()
try:
    while True:
        request = urllib.request.Request(args.router.rstrip('/') + '/api/backend', data=body,
                                         headers={'Content-Type': 'application/json', 'X-Backend-Key': key})
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                print(response.read().decode(), flush=True)
        except Exception as error:
            print('Announcement failed:', error, flush=True)
        time.sleep(20)
except KeyboardInterrupt:
    pass  # Lease expires automatically; existing sessions are unaffected.

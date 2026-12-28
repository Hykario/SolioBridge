#!/bin/bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../dev/work/linux/out"
sha256sum -c bridge-z2m-arm64.tar.gz.sha256
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
tar -xzf bridge-z2m-arm64.tar.gz -C "$temp"
cd "$temp/bridge-z2m"
mkdir -m 700 "$temp/data"
export ZIGBEE2MQTT_DATA="$temp/data"
./bridge-z2m --check
python3 - <<'PY'
import json, socket, subprocess, time, urllib.request
with socket.socket() as check:
    check.bind(("127.0.0.1", 18089))
client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
app = subprocess.Popen(["./bridge-z2m", "--run"])
try:
    for _ in range(120):
        if app.poll() is not None:
            raise SystemExit("Zigbee2MQTT exited early")
        try:
            with client.open("http://127.0.0.1:18089/data", timeout=3) as reply:
                if json.load(reply)["page"] != "form":
                    raise SystemExit("Unexpected setup state")
            with client.open("http://127.0.0.1:18089/", timeout=3) as reply:
                if b"<html" not in reply.read().lower():
                    raise SystemExit("Missing setup HTML")
            print("Standalone ARM64 onboarding passed")
            break
        except OSError:
            time.sleep(1)
    else:
        raise SystemExit("No response from the setup page")
finally:
    if app.poll() is None:
        app.terminate()
        try:
            app.wait(timeout=8)
        except subprocess.TimeoutExpired:
            app.kill()
            app.wait()
PY

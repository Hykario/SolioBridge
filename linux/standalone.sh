#!/bin/sh
# Unprivileged foreground application for a supported Linux account.
set -eu
umask 077
base=$(CDPATH='' cd -P "$(dirname "$0")" && pwd)
cd "$base"
if [ "$(id -u)" = 0 ]; then
    echo "Use a non-root application account." >&2
    exit 1
fi
export NODE_ICU_DATA="$base/usr/share/icu/76.1"
export NODE_EXTRA_CA_CERTS="$base/etc/ssl/certs/ca-certificates.crt"
export Z2M_ONBOARD_URL=http://127.0.0.1:18089
if ! command -v udevadm >/dev/null 2>&1; then
    export PATH="$base/tools:$PATH"
fi
case "$#" in
    0) set -- --check ;;
esac
case "$1" in
    --check)
        set -- -e '
          const assert = require("node:assert/strict");
          assert.equal(process.arch, "arm64");
          require("./opt/node_modules/@serialport/bindings-cpp").autoDetect();
          console.log(process.arch, process.version, "Zigbee2MQTT",
            require("./opt/node_modules/zigbee2mqtt/package.json").version,
            "native binding loaded");
        ' ;;
    --run)
        : "${ZIGBEE2MQTT_DATA:?Set ZIGBEE2MQTT_DATA to a dedicated writable absolute directory}"
        case "$ZIGBEE2MQTT_DATA" in
            /*) ;;
            *) echo "Absolute data path required" >&2; exit 1 ;;
        esac
        test -d "$ZIGBEE2MQTT_DATA" && test -w "$ZIGBEE2MQTT_DATA" || exit 1
        set -- "$base/opt/node_modules/zigbee2mqtt/index.js" ;;
    *) echo "Usage: $0 [--check | --run]" >&2; exit 1 ;;
esac
set -- "$base/lib/ld-musl-aarch64.so.1" --library-path "$base/lib:$base/usr/lib" "$base/usr/bin/node" "$@"
case "$(uname -m)" in
    aarch64|arm64) exec "$@" ;;
    *) exec qemu-aarch64 "$@" ;;
esac

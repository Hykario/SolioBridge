#!/bin/sh
# Fallback for serialport's read-only device enumeration.
set -eu
test "${1:-}" = info || exit 2
base=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
set -- "$base/lib/ld-musl-aarch64.so.1" --library-path "$base/lib:$base/usr/lib" "$base/bin/udevadm" "$@"
case "$(uname -m)" in
    aarch64|arm64) exec "$@" ;;
    *) exec qemu-aarch64 "$@" ;;
esac

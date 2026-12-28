#!/bin/bash
# Build an unsigned kernel container for offline checks only.
set -euo pipefail
cd "$1"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
case "${2:-lzma}" in
    lzma) format=lzma; target=uImage-unsigned ;;
    xz) format=xz; target=uImage.xz-unsigned ;;
    *) exit 2 ;;
esac
# SigmaStar arch/arm64/boot/Makefile uses the LZMA tag even for Image.xz.
xz --format="$format" -6 -c Image > "$tmp/compressed"
SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-0}" mkimage \
    -A arm64 -O linux -T kernel -C lzma -a 0x20200000 -e 0x20200000 \
    -n 'Bridge-MT PCUPID unsigned' -d "$tmp/compressed" "$tmp/uImage"
dumpimage -T kernel -p 0 -o "$tmp/extracted" "$tmp/uImage"
xz --format="$format" -dc "$tmp/extracted" | cmp Image -
python3 - "$tmp/uImage" <<'PY'
import struct
import sys
import zlib
from pathlib import Path

data = Path(sys.argv[1]).read_bytes()
header, payload = data[:64], data[64:]
magic, hcrc, _, size, load, entry, dcrc, os, arch, kind, comp = struct.unpack_from(
    ">7I4B", header
)
if (magic, os, arch, kind, comp) != (0x27051956, 5, 22, 2, 3):
    raise SystemExit("Expected a legacy ARM64 Linux LZMA kernel")
if load != 0x20200000 or entry != load or size != len(payload):
    raise SystemExit("Wrong load address, entry point or length")
if hcrc != zlib.crc32(header[:4] + bytes(4) + header[8:]) or dcrc != zlib.crc32(payload):
    raise SystemExit("Legacy image CRC mismatch")
PY
cp "$tmp/uImage" "$target"

#!/bin/bash
# Prepare a new per-device archive on Linux. No serial or storage device access.
set -euo pipefail
umask 077
if [[ ( $# != 3 && $# != 4 ) || $(id -u) == 0 ]]; then
    echo "As a regular user run: bash firmware/prepare.sh STOCK NEW IP [CURRENT]" >&2
    exit 2
fi
repo=$(cd "$(dirname "$0")/.." && pwd)
stock=$(realpath -e "$1")
dest=$(realpath "$2")
mkdir -p "$repo/dev/local-backups"
backups=$(realpath -e "$repo/dev/local-backups")
[[ $dest == "$backups/"* && ! -e $dest && ! -L $dest ]] || {
    echo "Use a fresh directory inside dev/local-backups/." >&2
    exit 1
}
cd "$repo"
(cd dev/work/linux/matter && sha256sum --check "$repo/linux/matter/SHA256SUMS") || {
    echo "Build and verify Matter with python -B linux/matter/build.py first." >&2
    exit 1
}
python3 -B linux/bridge_trial.py --verify-public firmware/root.squashfs
python3 -B - "$stock" "$3" <<'PY'
import ipaddress
from pathlib import Path
import sys
sys.path.insert(0, "linux")
from bridge_flash import stock_hash
ip = ipaddress.IPv4Address(sys.argv[2])
if not ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_unspecified:
    raise SystemExit("Supply the intended private LAN IPv4 address.")
stock_hash(Path(sys.argv[1]))
PY
mkdir "$dest"
mkdir "$dest/transport"
cp "$stock"/{first.img,second.img,SHA256SUMS} "$dest/"
cp firmware/{root.squashfs,SHA256SUMS} "$dest/transport/"
current=
if [[ $# == 4 ]]; then
    # Keep the existing identity only on the same board and LAN address.
    current=$(realpath -e "$4")
    cmp "$current/SHA256SUMS" "$stock/SHA256SUMS"
    openssl x509 -in "$current/access/cert.pem" -noout -checkend 0
    openssl x509 -in "$current/access/cert.pem" -noout -checkip "$3" | grep -q 'does match certificate'
    cmp <(openssl x509 -in "$current/access/cert.pem" -pubkey -noout) \
        <(openssl pkey -in "$current/access/key.pem" -pubout)
    mkdir "$dest/access"
    cp "$current/access/"{cert.pem,key.pem,fingerprint.txt,eth0,wlan0} "$dest/access/"
else
    python3 -B linux/ethernet_access.py "$dest/access" "$3" --stock "$stock"
fi
bash linux/board-root.sh --ethernet "$dest"
python3 -B - "$dest" "$current" <<'PY'
import hashlib
from pathlib import Path
import sys
sys.path.insert(0, "linux")
from bridge_flash import plan
from bridge_data import persistent
from bridge_trial import load_image
folder = Path(sys.argv[1])
previous = Path(sys.argv[2]) if sys.argv[2] else None
if not persistent(folder):
    raise SystemExit("Missing p8 identity")
if previous:
    # Cover every previously replaced sector for standalone stock recovery.
    # Only the new archive gets zero padding, outside the SquashFS data.
    size = len(load_image(previous / "release/root.squashfs"))
    root = folder / "release/root.squashfs"
    payload = load_image(root)
    if len(payload) < size:
        padded = payload.ljust(size, b"\0")
        with root.open("ab") as image:
            image.write(padded[len(payload):])
        root.with_name("SHA256SUMS").write_text(
            f"{hashlib.sha256(padded).hexdigest()}  root.squashfs\n", encoding="ascii"
        )
        print(f"Added {size - len(payload):,} zero bytes to cover the previous p6 write.")
job = plan(folder, previous)
print(f"Verified the stock reads, layout, kernel CRCs and {len(job.custom):,}-byte release.")
PY
echo "Archive prepared. Reserve the chosen IP for the MAC in access/eth0, then test in RAM."

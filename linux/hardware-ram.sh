#!/bin/bash
# Produce an offline ARM64 RAM test artifact with the board tree and LAN service.
set -euo pipefail
test "$(id -u)" != 0
here=$(cd "$(dirname "$0")" && pwd)
base=$(realpath "$here/../dev/work/linux/out")/hardware
out=$base/ram
mkdir -p "$out"
(cd "$base"; sha256sum -c SHA256SUMS; sha256sum -c kernel.sha256)
cd "${1:?pass a separate copy of the hardware kernel tree}"
export ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu-
cp "$base/hardware.cpio.gz" bridge.cpio.gz
scripts/config --set-str INITRAMFS_SOURCE bridge.cpio.gz
make olddefconfig
grep -qx CONFIG_SSTAR_BUILTIN_DTB=y .config
make -j10 vmlinux
cmp bridge.cpio.gz usr/initramfs_inc_data
cp .config "$out/kernel.config"
dtb=$out/bridge-mt-ram.dtb
cp "$base/bridge-mt.dtb" "$dtb"
fdtput -ts "$dtb" /chosen bootargs "console=ttyS0,115200n8 rdinit=/init LX_MEM=0x1000000000,0x1FB00000 cma=2M"
fdtput -ts "$dtb" /soc/sstar_sdmmc0 status disabled
# Drop the eight SD bus, power and reset entries from the reviewed pad table.
read -ra pads <<<"$(fdtget -tx "$dtb" /soc/padmux schematic)"
test "${#pads[@]}" = 147
test "${pads[2]}" = 20306
test "${pads[23]}" = 2030e
fdtput -tx "$dtb" /soc/padmux schematic "${pads[@]:24}"
test "$(fdtget "$dtb" /soc/sstar_sdmmc0 status)" = disabled
test "$(fdtget "$dtb" /soc/emac0 status)" = okay
aarch64-linux-gnu-objcopy -O binary -R .note -R .note.gnu.build-id -R .comment -S vmlinux "$out/Image"
python3 scripts/sstar/builtin_dtb_update.py "$out/Image" "$dtb"
python3 scripts/sstar/bin_option_update_int.py "$out/Image" '#IMG_SZ#' "$(stat -c %s "$out/Image")"
cd "$out"
python3 - <<'PY'
from pathlib import Path
import struct
image = Path("Image").read_bytes()
tree = Path("bridge-mt-ram.dtb").read_bytes()
offset = image.index(b"#MS_DTB#")
if (image[56:60] != b"ARM\x64" or image[offset+16:offset+16+len(tree)] != tree
        or struct.unpack_from("<I", image, offset+8)[0] != len(tree)
        or struct.unpack_from("<I", image, image.index(b"#IMG_SZ#")+8)[0] != len(image)
        or Path("../hardware.cpio.gz").read_bytes() not in image):
    raise SystemExit("Hardware RAM image mismatch")
PY
sha256sum Image kernel.config bridge-mt-ram.dtb > SHA256SUMS
sha256sum -c SHA256SUMS

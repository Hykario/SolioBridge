#!/bin/bash
# Use a dedicated copy of the configured driver tree, never the VM tree.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
base=$(realpath "$here/../dev/work/linux/out")
out=$base/sd-check
cd "${1:?pass a separate configured PCUPID driver source directory}"
export ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu-
vendor=SGS
if [[ -f arch/arm64/boot/dts/sstar/pcupid.dtsi ]]; then
    vendor=SSTAR
    out=$base/dlc173-unsigned
    if grep -Eq '^CONFIG_(SSTAR_VOLTAGE_CTRL|SSTAR_SELECT_EMMC|SSTAR_PMIC|MTD|SSTAR_FLASH)=[ym]' .config; then
        echo "Unexpected voltage or storage driver" >&2
        exit 1
    fi
fi
mkdir -p "$out"
for k in ARCH_PCUPID ${vendor}_SDMMC ${vendor}_PADMUX ${vendor}_GPIO MMC_BLOCK MSDOS_PARTITION SQUASHFS SQUASHFS_ZLIB EXT4_FS DEVTMPFS_MOUNT; do
    grep -qx "CONFIG_$k=y" .config
done
grep -qx 'CONFIG_UIMAGE_LOAD_ADDR=0x20200000' .config
grep -qx 'CONFIG_INITRAMFS_SOURCE=""' .config
scripts/config -e "${vendor}_BUILTIN_DTB"
make olddefconfig
grep -qx "CONFIG_${vendor}_BUILTIN_DTB=y" .config
make -j"$(nproc)" vmlinux
bash "$here/pcupid-tree.sh" "$out" yes
aarch64-linux-gnu-objcopy -O binary -R .note -R .note.gnu.build-id -R .comment -S vmlinux "$out/Image"
cp .config "$out/kernel.config"
cd "$out"
python3 - <<'PY'
from pathlib import Path
import struct

path = Path("Image")
data = bytearray(path.read_bytes())
tree = Path("bridge-mt-sd-probe.dtb").read_bytes()
if data[56:60] != b"ARM\x64" or tree[:4] != b"\xd0\x0d\xfe\xed":
    raise SystemExit("Unexpected ARM64 Image or DTB")
# Mirror the vendor builtin_dtb_update and bin_option_update_int layouts,
# checking both markers before writing any file.
if any(data.count(tag) != 1 for tag in (b"#MS_DTB#", b"#IMG_SZ#")):
    raise SystemExit("Missing or ambiguous SigmaStar image metadata")
dt = data.index(b"#MS_DTB#")
size = data.index(b"#IMG_SZ#")
if len(tree) >= 128 * 1024 or dt + 16 + len(tree) > len(data):
    raise SystemExit("DTB does not fit")
struct.pack_into("<I", data, size+8, len(data))
struct.pack_into("<I", data, dt+8, len(tree))
data[dt+16:dt+16+len(tree)] = tree
path.write_bytes(data)
PY
bash "$here/pcupid-uimage.sh" "$out" xz
sha256sum Image kernel.config bridge-mt-sd-probe.dtb uImage.xz-unsigned > SHA256SUMS
sha256sum -c SHA256SUMS
if [[ $vendor = SSTAR ]]; then
    python3 "$here/dlc173-check.py"
fi

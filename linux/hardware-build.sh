#!/bin/bash
# Build in a dedicated copy of the DLC173 tree. This never accesses a device.
set -euo pipefail
test "$(id -u)" != 0
here=$(cd "$(dirname "$0")" && pwd)
out=$(realpath "$here/../dev/work/linux/out")/hardware
ref=$(realpath "${2:?pass hardware kernel directory and stock DTB}")
mkdir -p "$out"
cd "${1:?pass dedicated kernel tree}"
export ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu-
test -f drivers/sstar/clk/pcupid/hal_complex_clk.c
grep -qx 'CONFIG_INITRAMFS_SOURCE=""' .config
if grep -q '^#define CLOCK_ALLOW_WRITE_DEBUGFS' drivers/clk/clk.c; then
    echo "Use a copy of the patched DLC173 kernel" >&2
    exit 1
fi
bash "$here/hardware-config.sh"
make -j10 vmlinux
python3 "$here/hardware_tree.py" "$ref" "$out/bridge-mt.dtb"
aarch64-linux-gnu-objcopy -O binary -R .note -R .note.gnu.build-id -R .comment -S vmlinux "$out/Image"
cp .config "$out/kernel.config"
python3 scripts/sstar/builtin_dtb_update.py "$out/Image" "$out/bridge-mt.dtb"
python3 scripts/sstar/bin_option_update_int.py "$out/Image" '#IMG_SZ#' "$(stat -c %s "$out/Image")"
bash "$here/pcupid-uimage.sh" "$out" xz
cd "$out"
python3 - "$here" <<'PY'
import runpy, sys
from pathlib import Path
verify = runpy.run_path(sys.argv[1] + "/dlc173-check.py")
data = Path("uImage.xz-unsigned").read_bytes()
verify["check_kernel"](data, Path("Image").read_bytes(), Path("bridge-mt.dtb").read_bytes())
if len(data) > 0x5000 * 512:
    raise SystemExit("Outside kernel read window")
PY
sha256sum Image kernel.config bridge-mt.dtb uImage.xz-unsigned > kernel.sha256
sha256sum -c kernel.sha256

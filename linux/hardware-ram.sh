#!/bin/bash
# Build a diskless first-boot probe. Keep the full gateway in the virtual LAN test.
set -euo pipefail
test "$(id -u)" != 0
here=$(cd "$(dirname "$0")" && pwd)
base=$(realpath "$here/../dev/work/linux/out")/hardware
out=$base/ram
mkdir -p "$out"
(cd "$base"; sha256sum -c kernel.sha256)
cd "${1:?pass a separate copy of the hardware kernel tree}"
export ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu-
cmp .config "$base/kernel.config"
root=$here/../firmware/root.squashfs
python3 -B "$here/bridge_trial.py" --verify-public "$root"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
unsquashfs -strict-errors -no-progress -no-xattrs -d "$tmp/root" "$root" \
    bin/busybox lib/ld-musl-aarch64.so.1
cp "$here/hardware-probe.sh" "$tmp/init"
cat >"$tmp/list" <<EOF
dir /bin 0755 0 0
dir /lib 0755 0 0
dir /dev 0755 0 0
dir /sys 0755 0 0
dir /proc 0755 0 0
nod /dev/console 0600 0 0 c 5 1
file /init $tmp/init 0755 0 0
file /bin/busybox $tmp/root/bin/busybox 0755 0 0
file /lib/ld-musl-aarch64.so.1 $tmp/root/lib/ld-musl-aarch64.so.1 0755 0 0
slink /lib/libc.musl-aarch64.so.1 ld-musl-aarch64.so.1 0777 0 0
EOF
for name in sh mount cat ip tr uname sleep reboot hexdump; do
    echo "slink /bin/$name busybox 0777 0 0" >>"$tmp/list"
done
usr/gen_init_cpio -t 0 "$tmp/list" | gzip -n -9 >bridge.cpio.gz
cp bridge.cpio.gz "$out/probe.cpio.gz"
scripts/config --set-str INITRAMFS_SOURCE bridge.cpio.gz -d MMC -d ATA -d SCSI -d USB_STORAGE
make olddefconfig
if grep -E '^CONFIG_(MMC|SSTAR_SDMMC|SSTAR_FCIE|MTD|SSTAR_FLASH|ATA|SCSI|BLK_DEV_SD|USB_STORAGE|VIRTIO_BLK)=[ym]$' .config; then
    echo "Unexpected storage support in RAM probe" >&2
    exit 1
fi
for option in SSTAR_BUILTIN_DTB SSTAR_PAD_INIT SSTAR_RIU_TIMEOUT SSTAR_EMAC BLK_DEV_INITRD RD_GZIP DEVTMPFS ZRAM TEE OPTEE; do
    grep -qx "CONFIG_$option=y" .config
done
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
python3 -B "$here/check_ram_tree.py" --hardware --reference "$base/bridge-mt.dtb"
aarch64-linux-gnu-objcopy -O binary -R .note -R .note.gnu.build-id -R .comment -S vmlinux "$out/Image"
python3 scripts/sstar/builtin_dtb_update.py "$out/Image" "$dtb"
python3 scripts/sstar/bin_option_update_int.py "$out/Image" '#IMG_SZ#' "$(stat -c %s "$out/Image")"
cd "$out"
bash "$here/pcupid-uimage.sh" "$out" xz
python3 -B - "$here" <<'PY'
from pathlib import Path
import runpy
import sys
image = Path("Image").read_bytes()
tree = Path("bridge-mt-ram.dtb").read_bytes()
kernel = Path("uImage.xz-unsigned").read_bytes()
verify = runpy.run_path(sys.argv[1] + "/dlc173-check.py")
verify["check_kernel"](kernel, image, tree)
if image.count(Path("probe.cpio.gz").read_bytes()) != 1:
    raise SystemExit("Missing or duplicated RAM probe")
PY
sha256sum Image kernel.config bridge-mt-ram.dtb probe.cpio.gz uImage.xz-unsigned > SHA256SUMS
sha256sum -c SHA256SUMS

#!/bin/bash
# Work on a private copy of the patched DLC173 build, never on a device.
set -euo pipefail
test "$(id -u)" != 0
here=$(cd "$(dirname "$0")" && pwd)
out=$(realpath "$here/../dev/work/linux/out")
src=$(realpath "${1:?pass configured DLC173 kernel directory}")
work=${2:?pass new scratch directory on Linux}
cmp "$src/.config" "$out/dlc173-unsigned/kernel.config"
(cd "$out/pcupid-drivers" && sha256sum -c SHA256SUMS)
mkdir "$work"
cp -a "$src/." "$work/"
cd "$work"
cp "$out/bridge-ram.cpio.gz" bridge.cpio.gz
gzip -t bridge.cpio.gz
scripts/config --set-str INITRAMFS_SOURCE bridge.cpio.gz -d SSTAR_BUILTIN_DTB
export ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu-
make olddefconfig
make -j10 vmlinux
dest="$out/dlc173-ram"
mkdir -p "$dest"
cmp bridge.cpio.gz usr/initramfs_inc_data
aarch64-linux-gnu-objcopy -O binary -R .note -R .note.gnu.build-id -R .comment -S vmlinux "$dest/Image"
cp .config "$dest/kernel.config"
bash "$here/pcupid-tree.sh" "$dest" no
cd "$dest"
sha256sum Image kernel.config bridge-mt-draft.dtb > SHA256SUMS
sha256sum -c SHA256SUMS

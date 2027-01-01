#!/bin/bash
# Build the independent UART recovery candidate from the reviewed public root.
# This has no disk, device or private archive argument and no deployment mode.
set -euo pipefail
test "$(id -u)" != 0
test "$#" = 0
here=$(cd "$(dirname "$0")" && pwd)
base=$here/../firmware/root.squashfs
out=$here/../dev/work/linux/out/recovery
python3 -B "$here/bridge_trial.py" --verify-public "$base"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
cd "$temp"
umask 022
unsquashfs -strict-errors -no-progress -no-xattrs -d root "$base" \
    bin/busybox lib/ld-musl-aarch64.so.1
cd root
mkdir -p dev proc sys tmp run data etc usr/bin
ln -s ld-musl-aarch64.so.1 lib/libc.musl-aarch64.so.1
echo 'SolioBridge Bridge-MT V1.1 SDK 197 UART recovery' >etc/soliobridge-recovery
# The launcher starts /bin/sh as PID 1. Its public bootstrap supplies the TLS
# helper in RAM. The factory identity reader is deliberately absent.
applets=$(qemu-aarch64 -L . bin/busybox --list)
for name in ash awk base64 blockdev cat chmod chroot cp dd dmesg grep head ifconfig \
    ip ls mkdir mount mv nc poweroff reboot rm rmdir sed sha256sum sleep stat \
    sync tar test touch udhcpc umount wc; do
    grep -qx "$name" <<<"$applets"
    ln -s busybox "bin/$name"
done
# Alpine ash otherwise prints "~ # " on a fresh boot. Retain the checked
# maintenance prompt and the PID 1 command name expected by both writers.
ln -s /bin/busybox usr/bin/sh
printf '%s\n' '#!/bin/ash' 'export PS1="/ # "' 'exec /usr/bin/sh "$@"' >bin/sh
chmod 755 bin/sh
qemu-aarch64 -L . bin/ash -e <<'ASH'
test "$((609274 * 512))" = 311948288
ASH
mksquashfs . "$temp/recovery.squashfs" -noappend -all-root -no-xattrs \
    -comp xz -b 131072 -all-time 0 -mkfs-time 0 -no-progress \
    -p 'dev/console c 600 0 0 5 1'
test "$(stat -c %s "$temp/recovery.squashfs")" -le $((49956 * 512))
unsquashfs -cat "$temp/recovery.squashfs" bin/busybox | cmp - bin/busybox
unsquashfs -cat "$temp/recovery.squashfs" lib/ld-musl-aarch64.so.1 | cmp - lib/ld-musl-aarch64.so.1
mkdir -p "$out"
cp "$temp/recovery.squashfs" "$out/"
cd "$out"
sha256sum recovery.squashfs >SHA256SUMS
sha256sum -c SHA256SUMS
echo 'Virtual test image only. Keep the factory p7 recovery filesystem intact.'

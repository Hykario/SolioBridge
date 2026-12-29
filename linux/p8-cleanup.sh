#!/bin/sh
# Run from checked p7 maintenance only. Never accept a path over the wire.
set -eu
test "$#" = 2
for hash in "$1" "$2"; do
    test "$(printf %s "$hash" | wc -c)" = 64
    case "$hash" in *[!0-9a-f]*) exit 1 ;; esac
done
sh /tmp/p8.sh guard
grep -q ' /tmp tmpfs rw,' /proc/mounts
echo "$1  /dev/mmcblk0p8" | sha256sum -cs -
root=/tmp/cleanup
mkdir -m 700 "$root"
mount -t ext4 -o rw,nodev,nosuid,noexec,noatime,errors=remount-ro /dev/mmcblk0p8 "$root"
trap 'umount "$root"' EXIT
grep -q " 259:0 / $root rw,.* - ext4 " /proc/self/mountinfo
test "$(grep -c ' 259:0 ' /proc/self/mountinfo)" = 1
for dir in .bridge .bridge/ota .bridge/ota/downloaded; do
    test -d "$root/$dir" && test ! -L "$root/$dir" || exit 1
done
file=$root/.bridge/ota/downloaded/SStarOta.bin.gz
test -f "$file" && test ! -L "$file" || exit 1
case "$(stat -c %u:%h:%s "$file")" in
    0:1:98022215|0:1:100906980) ;;
    *) exit 1 ;;
esac
echo "$2  $file" | sha256sum -cs -
rm "$file"
sync
umount "$root"
trap - EXIT
rmdir "$root"
sh /tmp/p8.sh guard
echo BRIDGE_CACHE_REMOVED

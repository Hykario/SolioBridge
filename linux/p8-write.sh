#!/bin/sh
# One factory p8 extent per invocation. The host checks the complete live disk
# before starting, supplies both hashes, then checks the whole restored p8.
set -eu
target=/dev/mmcblk0p8
disk=/dev/mmcblk0
input=/tmp/trial/run/original

guard() {
    grep -q ' 179:7 / / ro,.* - squashfs /dev/root ' /proc/self/mountinfo
    test "$(cat /proc/1/comm)" = sh
    test "$(cat /sys/class/block/mmcblk0/dev)" = 179:0
    test "$(cat /sys/class/block/mmcblk0/size)" = 983040
    test "$(cat /sys/class/block/mmcblk0p6/dev)" = 179:6
    test "$(cat /sys/class/block/mmcblk0p6/start)" = 60559
    test "$(cat /sys/class/block/mmcblk0p6/size)" = 262337
    test "$(cat /sys/class/block/mmcblk0p8/dev)" = 259:0
    test "$(cat /sys/class/block/mmcblk0p8/start)" = 372884
    test "$(cat /sys/class/block/mmcblk0p8/size)" = 609274
    test -b "$target"
    test "$(stat -c %t:%T "$target")" = 103:0
    test "$(blockdev --getsize64 "$target")" = 311948288
    test "$(blockdev --getss "$target")" = 512
    test "$(blockdev --getro "$target")" = 0
    for part in mmcblk0p6 mmcblk0p8; do
        holders=$(ls -A "/sys/class/block/$part/holders")
        test -z "$holders"
    done
    test "$(grep -c ' 179:6 ' /proc/self/mountinfo)" = 0
    test "$(grep -c ' 259:0 ' /proc/self/mountinfo)" = 0
    test "$(wc -l </proc/swaps)" = 1
}

check_file() {
    test -f "$1"
    test ! -L "$1"
    test "$(stat -c %s "$1")" = "$((count * 512))"
    digest=$(sha256sum "$1")
    test "${digest%% *}" = "$2"
}

check_extent() {
    # A bounded tmpfs copy keeps short reads and dd errors visible to ash.
    dd if="$target" bs=512 skip="$first" count="$count" >"$readback"
    check_file "$readback" "$1"
}

case "${1-}" in
    guard)
        test "$#" = 1
        guard
        echo BRIDGE_P8_READY
        exit 0 ;;
    check|restore) test "$#" = 4 ;;
    *) exit 1 ;;
esac
case "$2" in [0-9]|1[0-8]) ;; *) exit 1 ;; esac
for hash in "$3" "$4"; do
    test "${#hash}" = 64
    case "$hash" in *[!0-9a-f]*) exit 1 ;; esac
done
first=$(($2 * 32768))
count=$((609274 - first))
if test "$count" -gt 32768; then count=32768; fi

guard
grep -q ' /tmp tmpfs rw,' /proc/mounts
check_file "$input" "$4"
umask 077
mkdir /tmp/p8-$$
readback=/tmp/p8-$$/chunk
trap 'rm -f "$readback"; rmdir /tmp/p8-$$' EXIT
check_extent "$3"
if test "$1" = check; then
    echo BRIDGE_P8_CHECKED
    exit 0
fi

guard
dd if="$input" of=/dev/mmcblk0p8 bs=512 seek="$first" count="$count" conv=notrunc,fsync
sync
blockdev --flushbufs "$target"
blockdev --flushbufs "$disk"
check_extent "$4"
echo BRIDGE_P8_VERIFIED

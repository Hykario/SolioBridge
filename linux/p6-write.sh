#!/bin/sh
# Run ONLY from the factory p7 recovery boot. The host checks this file in
# tmpfs before invoking it. No device name or offset is supplied by the caller.
set -eu
target=/dev/mmcblk0p6
disk=/dev/mmcblk0
blocks=@BLOCKS@
check() {
    echo "$1  $2" | sha256sum -cs -
}
guard() {
    grep -q ' 179:7 / / ro,.* - squashfs /dev/root ' /proc/self/mountinfo
    test "$(cat /proc/1/comm)" = sh
    test "$(cat /sys/class/block/mmcblk0/size)" = 983040
    test "$(cat /sys/class/block/mmcblk0p6/dev)" = 179:6
    test "$(cat /sys/class/block/mmcblk0p6/start)" = 60559
    test "$(cat /sys/class/block/mmcblk0p6/size)" = 262337
    test "$(blockdev --getsize64 "$target")" = 134316544
    test "$(blockdev --getss "$target")" = 512
    test "$(blockdev --getro "$target")" = 0
    test -z "$(ls /sys/class/block/mmcblk0p6/holders)"
    test "$(grep -c ' 179:6 ' /proc/self/mountinfo)" = 0
    test "$(wc -l </proc/swaps)" = 1
    test "$blocks" -gt 0 && test "$blocks" -le 32792 || exit 1
}
guard
check @ORIGINAL@ /tmp/trial/run/original
check @CUSTOM@ /tmp/bridge.sq
case "$1" in
    install|check)
        input=/tmp/bridge.sq
        expected=@NEW_DISK@
        check @OLD_DISK@ "$disk"
        ;;
    restore|check-restore)
        input=/tmp/trial/run/original
        # After an update OLD_DISK includes the previous custom root.
        # Always verify the restored disk against the original stock capture.
        expected=@STOCK_DISK@
        # Also permit a partial install. Every byte outside its range must
        # still match this unit's backup, including the unused tail of p6.
        outside=$(
            { head -c 31006208 "$disk"
              dd if="$disk" bs=512 skip=$((60559 + blocks * 8)) 2>/dev/null
            } | sha256sum
        )
        test "${outside%% *}" = @OUTSIDE@
        ;;
    *) exit 1 ;;
esac
test "$(stat -c %s "$input")" = "$((blocks * 4096))"
guard
echo BRIDGE_P6_READY
case "$1" in check|check-restore) exit 0 ;; esac
dd if="$input" of=/dev/mmcblk0p6 bs=4096 count="$blocks" conv=notrunc,fsync
sync
blockdev --flushbufs "$target"
blockdev --flushbufs "$disk"
check "$expected" "$disk"
echo BRIDGE_DISK_VERIFIED

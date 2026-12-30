#!/bin/sh
# First boot only. No disk mounts, DHCP, servers or persistent settings.
set -eu
export PATH=/bin
test "$$" = 1 || exit 1
finish() {
    if [ "$?" != 0 ]; then echo "BRIDGE_PROBE_FAIL $stage"; fi
    sleep 2
    reboot -f
    while :; do sleep 60; done
}
stage=console
trap finish EXIT
mount -t devtmpfs devtmpfs /dev
exec </dev/console >/dev/console 2>&1
mount -t proc proc /proc
mount -t sysfs sysfs /sys
echo "BRIDGE_PROBE kernel=$(uname -r)"
stage=cpu
test "$(cat /sys/devices/system/cpu/online)" = 0-3
stage=memory
read -r label total unit </proc/meminfo
test "$label" = MemTotal:
test "$unit" = kB
test "$total" -gt 450000
test "$total" -le 519168
echo "BRIDGE_PROBE memory=$total KiB"
stage=storage
test "$(cat /sys/block/zram0/disksize)" = 0
for disk in /sys/block/*; do
    case "$disk" in /sys/block/zram*|/sys/block/loop*|/sys/block/ram*) ;; *) exit 1 ;; esac
done
stage=board
model=$(tr -d '\000' </sys/firmware/devicetree/base/model)
case "$model" in
    'Bridge-MT V1.1 hardware test')
        test -c /dev/ttyS0
        test -c /dev/tee0
        test -c /dev/ttyS8
        for n in 6 7 8; do
            chip=/sys/class/pwm/pwmchip$n
            test "$(cat "$chip/npwm")" = 1
            test "$(hexdump -v -e '1/1 "%02x"' "$chip/device/of_node/channel")" = "0000000$n"
        done
        ;;
    linux,dummy-virt) ;;
    *) exit 1 ;;
esac
stage=ethernet
ip link set eth0 up
tries=20
while [ "$(cat /sys/class/net/eth0/carrier)" != 1 ]; do
    test "$tries" -gt 0
    tries=$((tries - 1))
    sleep 1
done
echo "BRIDGE_PROBE_PASS model=$model cpu=4 storage=ram eth0=carrier"

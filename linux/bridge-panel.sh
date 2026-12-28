#!/bin/sh
# Bridge-MT V1.1, stock 6.1.111-rt42. Run once before dropping to nobody.
set -eu
umask 022

cell() {
    # Device tree cells are big endian.
    hexdump -v -e '1/1 "%02x"' "$1"
}

case "${1:-}" in
    init)
        # A missing peripheral must not block the other one or the gateway.
        sh "$0" button || echo "Bridge button unavailable" >&2
        sh "$0" led || echo "Bridge RGB indicator unavailable" >&2
        ;;
    button)
        test "$(cell /sys/firmware/devicetree/base/gpio-keys/user_key/linux,code)" = 0000006c
        for ev in /sys/class/input/event*; do
            test -r "$ev/device/name" || continue
            test "$(cat "$ev/device/name")" = gpio-keys || continue
            node=/dev/input/${ev##*/}
            test -c "$node"
            chown root:nobody "$node"
            chmod 640 "$node"
            echo "$node" >/run/bridge-panel-key
            exit 0
        done
        exit 1
        ;;
    led)
        # Verify all three controllers before exporting any. Factory indicator
        # uses R=6, G=8, B=7 with channel 0 on each single-output controller.
        for index in 6 8 7; do
            chip=/sys/class/pwm/pwmchip$index
            test "$(cat "$chip/npwm")" = 1
            test "$(cell "$chip/device/of_node/channel")" = "0000000$index"
        done
        for index in 6 8 7; do
            chip=/sys/class/pwm/pwmchip$index
            pwm=$chip/pwm0
            if [ ! -d "$pwm" ]; then
                echo 0 >"$chip/export"
                sleep 0.02
            fi
            if [ "$(cat "$pwm/enable")" = 0 ]; then
                echo 100000 >"$pwm/period"
                echo normal >"$pwm/polarity"
                echo 0 >"$pwm/duty_cycle"
                echo 1 >"$pwm/enable"
            fi
            test "$(cat "$pwm/period")" = 100000
            test "$(cat "$pwm/polarity")" = normal
            test "$(cat "$pwm/enable")" = 1
            chown root:nobody "$pwm/duty_cycle"
            chmod 660 "$pwm/duty_cycle"
        done
        touch /run/bridge-panel-led
        ;;
    *) exit 2 ;;
esac

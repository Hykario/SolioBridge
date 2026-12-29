#!/bin/sh
# Board-only services. No storage initialization, pairing or raw GPIO writes.
set -eu
PATH=/sbin:/bin:/usr/sbin:/usr/bin
dhcp() {
    udhcpc -f -i "$1" -x hostname:bridge-mt-test -T 3 -t 4 -A 10 \
        -p "/run/udhcpc-$1.pid" -s /usr/lib/bridge/dhcp &
}
case "${1:-}" in
    stratum|periodic|unsync|step)
        # BusyBox ntpd -S. Event scripts may run concurrently, especially
        # immediately after a clock step. Use monotonic uptime for freshness.
        test -n "${bridge_ntp:-}" || exit 1
        test "$1" != step || exit 0
        umask 077
        sample=/run/wireless/ntp-status
        read -r elapsed rest </proc/uptime
        if [ "$1" = unsync ]; then stratum=16; fi
        printf '%s %s %s\n' "$bridge_ntp" "${stratum:-16}" "$elapsed" >"$sample.$$"
        mv -f "$sample.$$" "$sample"
        ;;
    network)
        # Drivers may finish probing after init. Do not block the local gateway.
        for dev in eth0 eth1; do
            (
                while [ ! -e "/sys/class/net/$dev/address" ]; do sleep 2; done
                # This unit received a different local address on every boot.
                # Keep its provisioned eth0 address stable across DHCP requests.
                if [ "$dev" = eth0 ] && [ -f /etc/bridge-web/eth0 ]; then
                    ip link set eth0 address "$(cat /etc/bridge-web/eth0)" || echo "Keeping current eth0 address"
                fi
                # The SDK refuses to open a port with an unset station address.
                # Preserve valid factory addresses, including locally administered ones.
                case "$(cat "/sys/class/net/$dev/address")" in
                    00:00:00:00:00:00|?[13579bBdDfF]:*)
                        suffix=$(hexdump -n 5 -e '5/1 ":%02x"' /dev/urandom)
                        ip link set "$dev" address "02$suffix"
                        echo "Using a temporary local MAC for $dev"
                        ;;
                esac
                while ! ip link set "$dev" up 2>/dev/null; do sleep 3; done
                # The physical dashboard supervisor reads the confirmed profile
                # after p8 mounts. Avoid exposing a DHCP address before static.
                # QEMU and images without that supervisor still need early DHCP.
                if [ "$dev" = eth0 ] && [ -f /etc/bridge-web/key.pem ] &&
                   [ -f /opt/ipv4.cjs ] && [ ! -b /dev/vda ]; then
                    touch /run/eth0-ready
                    exit 0
                fi
                dhcp "$dev"
                wait
            ) &
        done
        wait
        ;;
    start)
        # Only grant the gateway the coordinator's serial device.
        for i in $(seq 1 15); do
            if [ -c /dev/ttyS8 ]; then
                chown root:nobody /dev/ttyS8
                chmod 660 /dev/ttyS8
                break
            fi
            sleep 1
        done
        # Radio firmware must be explicitly opted into after checking the ID.
        if [ -f /data/hardware/aic-usb-enable ]; then
            "$0" aic || echo "AIC USB adapter unavailable"
        fi
        if [ -f /data/hardware/wpa.conf ]; then
            "$0" wifi || echo "Wi-Fi unavailable"
        fi
        if [ -f /data/hardware/bluetooth-enable ]; then
            "$0" bluetooth || echo "Bluetooth unavailable"
        fi
        ;;
    radios)
        # V1.1 uses a single AIC8800D80 USB device. Loading firmware changes
        # the USB product ID. Refuse an unrelated module or kernel release.
        test "$(uname -r)" = 6.1.111-rt42
        modules=/lib/modules/6.1.111-rt42
        usb_id() {
            for dev in /sys/bus/usb/devices/*; do
                [ -r "$dev/idVendor" ] && [ -r "$dev/idProduct" ] || continue
                if [ "$(cat "$dev/idVendor"):$(cat "$dev/idProduct")" = "$1" ]; then return 0; fi
            done
            return 1
        }
        for i in $(seq 1 12); do usb_id a69c:8d80 || usb_id a69c:8d81 || { sleep 1; continue; }; break; done
        usb_id a69c:8d80 || usb_id a69c:8d81 || exit 1
        insmod "$modules/aic_load_fw.ko"
        for i in $(seq 1 10); do usb_id a69c:8d81 && break; sleep 1; done
        usb_id a69c:8d81 || exit 1
        # The stock USB module chose a new MAC at each boot on this board.
        # Supply its runtime parameter before wlan0 is registered for DHCP.
        wlan=$(cat /etc/bridge-web/wlan0)
        insmod "$modules/aic8800_fdrv.ko" wifi_mac_addr="$wlan" || echo "WLAN unavailable"
        insmod "$modules/aic_btusb.ko" || echo "Bluetooth unavailable"
        ;;
    aic)
        found=no
        for dev in /sys/bus/usb/devices/*; do
            [ -r "$dev/idVendor" ] && [ -r "$dev/idProduct" ] || continue
            if [ "$(cat "$dev/idVendor"):$(cat "$dev/idProduct")" = a69c:8d80 ]; then found=yes; fi
        done
        [ "$found" = yes ] || exit 1
        insmod /usr/lib/bridge/aic_load_fw.ko
        insmod /usr/lib/bridge/aic8800_fdrv.ko
        ;;
    wifi)
        test "$(stat -c %u:%a /data/hardware/wpa.conf)" = 0:600
        for i in $(seq 1 20); do [ ! -e /sys/class/net/wlan0 ] || break; sleep 1; done
        ip link set wlan0 up
        wpa_supplicant -B -i wlan0 -D nl80211 -c /data/hardware/wpa.conf
        dhcp wlan0
        ;;
    bluetooth)
        test -e /sys/class/bluetooth/hci0
        mkdir -p /run/dbus /run/bluetooth
        dbus-uuidgen --ensure=/run/machine-id
        dbus-daemon --system --fork
        /usr/lib/bluetooth/bluetoothd
        ;;
    led)
        # No color or polarity assumptions. Brief low-duty test only.
        case "${2:-}" in 6|7|8) ;; *) exit 2 ;; esac
        chip=/sys/class/pwm/pwmchip$2
        test "$(cat "$chip/npwm")" = 1
        test ! -e "$chip/pwm0"
        echo 0 >"$chip/export"
        trap 'echo 0 >"$chip/pwm0/enable"; echo 0 >"$chip/unexport"' EXIT
        echo 1000000 >"$chip/pwm0/period"
        echo 50000 >"$chip/pwm0/duty_cycle"
        echo 1 >"$chip/pwm0/enable"
        sleep 1
        ;;
    button)
        for ev in /sys/class/input/event*; do
            [ -f "$ev/device/name" ] || continue
            [ "$(cat "$ev/device/name")" = gpio-keys ] || continue
            # 64-bit Linux input_event: type, code and value at byte 16.
            exec hexdump -v -e '16/1 "" 1/2 "type=%u " 1/2 "code=%u " 1/4 "value=%d\n"' "/dev/${ev##*/}"
        done
        exit 1
        ;;
    speaker)
        # No mixer changes. Play a short, quiet test tone on the selected PCM.
        exec aplay -D "${2:-plughw:0,0}" /usr/lib/bridge/test.wav
        ;;
    status)
        ip addr show
        for bus in net bluetooth mmc_host pwm input udc sound gpio; do
            echo "$bus"
            ls "/sys/class/$bus" 2>/dev/null || true
        done
        ls /dev/ttyS8 2>/dev/null || true
        lsusb || true
        ;;
    *) echo "Use status, button, led 6|7|8, speaker [PCM], aic, wifi or bluetooth"; exit 2 ;;
esac

#!/bin/sh
# QEMU-only probes for the lab image. Never run on the physical board.
set -eu
test -b /dev/vda

post() {
    wget -qO /dev/null --header='Origin: http://127.0.0.1:8081' \
        --header='Content-Type: application/json' --post-data="$2" "http://127.0.0.1:8081/$1"
}

case "${1:-}" in
    tools)
        iw --version
        wpa_supplicant -v
        bluetoothctl --version
        /usr/lib/bluetooth/bluetoothd --version
        dbus-daemon --version
        aplay --version
        amixer --version
        test -r /usr/lib/bridge/test.wav
        test -c /dev/null
        echo BRIDGE_HARDWARE_TOOLS_PASS
        exit 0 ;;
    gateway) volume=$2 ;;
    *) exit 2 ;;
esac

for _ in $(seq 1 60); do
    if wget -qO /run/status http://127.0.0.1:8081/status 2>/dev/null &&
        grep -q '"broker":"Online"' /run/status; then break; fi
    sleep 1
done
grep -q '"broker":"Online"' /run/status
wget -qO /run/page http://127.0.0.1:8081/
cmp /run/page /opt/index.html
if [ -z "$volume" ]; then
    grep -q '^tmpfs /data tmpfs ' /proc/mounts
    echo BRIDGE_VOLATILE_PASS
elif [ -f /data/app/gateway.json ]; then
    grep -q '"topic":"persistence_test"' /run/status
    echo BRIDGE_PERSISTENCE_PASS
else
    post apply '{"mode":"setup","local":true,"server":"mqtt://127.0.0.1:1883","topic":"persistence_test","user":"","password":"","ha":true,"port":"/dev/ttyS8","network":"dhcp","address":"10.0.2.15","dns":"10.0.2.3"}'
    echo BRIDGE_ROOT_PASS
fi
post shutdown '{}'

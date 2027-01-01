#!/bin/sh
set -efu
umask 022
# udhcpc exports the interface and address. A deconfig event has no address.
case "${interface:-}" in
    eth0) metric=10 ;;
    eth1) metric=20 ;;
    wlan0) metric=30 ;;
    *) exit 1 ;;
esac
# Serialize DHCP workers and direct static updates across the interfaces.
# A late hook from an old client may have been queued during a mode change.
exec 9>/run/bridge-ipv4.lock
flock 9
if [ -n "${bridge_client:-}" ] &&
   [ "$bridge_client" != "$(cat "/run/wireless/client-$interface" 2>/dev/null || true)" ]; then
    exit 0
fi
update_resolver() {
    active=offline
    : >/run/resolv.conf.new
    for dev in eth0 eth1 wlan0; do
        [ -s "/run/lease-$dev" ] || continue
        if [ "$active" = offline ]; then active=$(cat "/run/mode-$dev"); fi
        if [ -s "/run/dns-$dev" ]; then
            cat "/run/dns-$dev" >/run/resolv.conf.new
            break
        fi
    done
    mv -f /run/resolv.conf.new /run/resolv.conf
    echo "$active" >/run/netmode
}
clear_interface() {
    rm -f "/run/lease-$interface" "/run/dns-$interface" "/run/gateway-$interface" "/run/mode-$interface"
    ip route del default dev "$interface" metric "$metric" 2>/dev/null || true
    ifconfig "$interface" 0.0.0.0 2>/dev/null || true
    update_resolver
}
case "$1" in
    deconfig) clear_interface ;;
    bound|renew|static)
        : "${ip:?Missing IPv4 address}"
        mode=dhcp
        if [ "$1" = static ]; then mode=static; fi
        ifconfig "$interface" "$ip" netmask "${subnet:-255.255.255.0}" up
        ip route del default dev "$interface" metric "$metric" 2>/dev/null || true
        : >"/run/gateway-$interface"
        for gateway in ${router:-}; do
            if ip route add default via "$gateway" dev "$interface" metric "$metric"; then
                echo "$gateway" >"/run/gateway-$interface"
            elif [ "$mode" = static ]; then
                clear_interface
                exit 1
            fi
            break
        done
        for server in ${dns:-}; do echo "nameserver $server"; done >"/run/dns-$interface"
        echo "$mode" >"/run/mode-$interface"
        echo "$ip" >"/run/lease-$interface.new"
        mv -f "/run/lease-$interface.new" "/run/lease-$interface"
        update_resolver
        if [ "$mode" = dhcp ]; then echo "Bridge-MT DHCP $interface $ip"
        else echo "Bridge-MT Static $interface $ip"; fi
        ;;
esac

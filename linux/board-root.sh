#!/bin/bash
# Build local files only. Run as an ordinary Linux user.
set -euo pipefail
test "$(id -u)" != 0
here=$(cd "$(dirname "$0")" && pwd)
out=$here/../dev/work/linux/out
profile=board-root
compression=gzip
private=
case ${1:-} in
    "") ;;
    --hardware) profile=hardware ;;
    --stock-root) profile=stock-root; compression=xz ;;
    --ethernet)
        profile=stock-root
        compression=xz
        private=$(realpath "${2:?Provide the private upgrade archive folder}")
        [[ $private == "$(realpath "$here/../dev/local-backups")/"* ]]
        test -f "$private/access/key.pem"
        test -f "$private/transport/root.squashfs"
        test ! -e "$private/release/root.squashfs"
        (umask 077; mkdir -p "$private/release")
        # Only the reviewed, key-free release can be sent in cleartext.
        python3 -B "$here/bridge_trial.py" --verify-public "$private/transport/root.squashfs"
        ;;
    *) echo "Usage: bash board-root.sh [--hardware | --stock-root | --ethernet private-folder]" >&2; exit 2 ;;
esac
# Files created inside the image must be readable by the gateway account.
# Limit access to the build directory and the private output separately.
umask 022
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
if [[ -n $private ]]; then
    # The base already has the ARM64 packages, symlinks, users and groups.
    # Recreate the console node at pack time, without root privileges.
    # Preserve the packaged file modes inside the private mktemp directory.
    (umask 000; unsquashfs -strict-errors -no-progress -no-xattrs -d "$tmp/root" \
        -excludes "$private/transport/root.squashfs" dev/console)
    cd "$tmp/root"
    test -f etc/bridge-stock-root
    test ! -e etc/bridge-web
    install -m 755 "$here/bridge-hardware.sh" usr/sbin/bridge-hardware
    install -m 755 "$here/bridge-storage.sh" usr/sbin/bridge-storage
    install -m 755 "$here/hardware-dhcp.sh" usr/lib/bridge/dhcp
    install -m 755 "$here/"bridge-{panel,speaker}.sh "$here/ssh-session.sh" opt/
    install -m 644 "$here/"{panel,bridge-zigbee}.cjs opt/
    python3 -B "$here/panel-voice.py"
    python3 -B "$here/radio-pack.py" "$private/first.img"
    install -m 644 "$here/"{bridge-bluetooth,radio,ssh,ipv4,owner,enrollment}.cjs opt/
    install -m 644 "$here/update-key.pub" "$here/"{network,sensors,bthome,updates,app-update,boot-update,diagnostics,build-id,snapshot,recovery-export}.cjs opt/
    install -m 644 "$here/"{network-ui,sensors,updates,language,ssh}.js opt/
    install -m 644 "$here/../dev/work/linux/matter/matter.mjs" opt/matter.mjs
    (cd opt && sha256sum --check "$here/matter/SHA256SUMS")
    install -m 644 "$here/lan-status.cjs" opt/
else
    if [[ $profile != stock-root ]]; then
        (cd "$out/pcupid-drivers" && sha256sum -c SHA256SUMS)
    fi
    mkdir -p "$tmp/root" "$tmp/data" "$out/$profile"
    cd "$tmp/root"
    gzip -dc "$out/bridge-ram.cpio.gz" | cpio -idmu --no-absolute-filenames --no-preserve-owner -f dev/console
    mkdir -p data run tmp
    rm -f init linuxrc opt/ram-test.cjs etc/resolv.conf
    touch etc/bridge-board etc/resolv.conf
fi
install -m 755 "$here/board-init" linuxrc
install -m 644 "$here/"{manager,gateway-settings}.cjs opt/
install -m 644 "$here/../docs/assets/icon.png" opt/soliobridge.png
if [[ -z $private && ( $profile = hardware || $profile = stock-root ) ]]; then
    python3 "$here/hardware_root.py" "$PWD"
fi
if [[ $profile = stock-root ]]; then
    # Keep the vendor kernel and its own drivers. In particular, never bundle
    # external modules linked against our separately built development kernel.
    touch etc/bridge-stock-root
    if [[ -n $private ]]; then
        mkdir etc/bridge-web
        python3 -B "$here/bridge_data.py" "$private/first.img" >etc/bridge-web/p8.sha256
        install -m 600 "$private/access/key.pem" etc/bridge-web/
        install -m 644 "$private/access/cert.pem" etc/bridge-web/
        tr -d '\r' <"$private/access/eth0" >etc/bridge-web/eth0
        tr -d '\r' <"$private/access/wlan0" >etc/bridge-web/wlan0
        for dev in eth0 wlan0; do
            addr=$(cat "etc/bridge-web/$dev")
            [[ $addr =~ ^[0-9a-f][02468ace](:[0-9a-f]{2}){5}$ && $addr != 00:00:00:00:00:00 ]]
        done
        [[ $(cat etc/bridge-web/eth0) != "$(cat etc/bridge-web/wlan0)" ]]
        install -m 644 "$here/"{index.html,ethernet.cjs,login.html} opt/
        build=$(cat etc/bridge-hardware "$here/board-root.sh" linuxrc usr/sbin/bridge-{hardware,storage} \
            opt/bridge-{panel,speaker}.sh opt/ssh-session.sh opt/{panel,bridge-zigbee}.cjs \
            opt/{bridge-bluetooth,radio,ssh,ipv4,owner,enrollment}.cjs "$here/"radio-pack.{json,py} \
            opt/update-key.pub opt/{network,sensors,bthome,updates,app-update,boot-update,diagnostics,build-id,snapshot,recovery-export}.cjs \
            opt/{network-ui,sensors,updates,language,ssh}.js opt/matter.mjs \
            "$here/panel-voice.py" usr/lib/bridge/voice/*.wav \
            usr/lib/bridge/dhcp opt/{manager.cjs,gateway-settings.cjs,lan-status.cjs,index.html,soliobridge.png,ethernet.cjs,login.html} \
            etc/bridge-web/{cert.pem,eth0,wlan0,p8.sha256} | sha256sum)
    else
        build=$(cat etc/bridge-hardware "$here/board-root.sh" opt/soliobridge.png | sha256sum)
    fi
    printf 'bridge-mt-%s\n' "${build:0:12}" >etc/bridge-hardware
    cat etc/bridge-hardware
elif [[ $profile = hardware ]]; then
    if [[ -d "$out/hardware/aic" ]]; then
        (cd "$out/hardware/aic" && sha256sum -c SHA256SUMS)
        cp "$out"/hardware/aic/*.ko usr/lib/bridge/
        cp -r "$out/hardware/aic/aic8800D80" lib/firmware/
    fi
    # A separate initramfs for a diskless guest. Linux does not mount devtmpfs
    # automatically when running /init from an initramfs.
    printf '%s\n' '#!/bin/sh' 'set -eu' 'mount -t devtmpfs devtmpfs /dev' \
        'exec /linuxrc </dev/console >/dev/console 2>&1' >init
    chmod 755 init
    find . -print0 | sort -z | cpio --null --quiet --reproducible -o -H newc --owner=0:0 |
        gzip -n -2 >"$tmp/hardware.cpio.gz"
    rm init
    cp "$tmp/hardware.cpio.gz" "$out/hardware/"
fi
test -x usr/bin/node
test -x usr/sbin/mosquitto
test -f opt/node_modules/zigbee2mqtt/package.json
mksquashfs . "$tmp/root.squashfs" -noappend -all-root -no-xattrs -comp "$compression" -b 131072 \
    -all-time 0 -mkfs-time 0 -no-progress -p 'dev/console c 600 0 0 5 1'
test "$(stat -c %s "$tmp/root.squashfs")" -le $((262337*512))
unsquashfs -cat "$tmp/root.squashfs" linuxrc | cmp - linuxrc
unsquashfs -cat "$tmp/root.squashfs" opt/soliobridge.png | cmp - "$here/../docs/assets/icon.png"
if [[ $profile = stock-root ]]; then
    if [[ -n $private ]]; then
        unsquashfs -cat "$tmp/root.squashfs" opt/matter.mjs | cmp - opt/matter.mjs
        cd "$private/release"
        umask 077
        touch PRIVATE
        cp "$tmp/root/etc/bridge-web/p8.sha256" PERSISTENT
    else
        cd "$out/$profile"
    fi
    cp "$tmp/root.squashfs" .
    sha256sum root.squashfs > SHA256SUMS
    exit 0
fi
printf 'bridge-mt-v1\n' >"$tmp/data/.bridge-volume"
truncate -s 64M "$tmp/test-data.ext4"
mkfs.ext4 -q -m 0 -d "$tmp/data" "$tmp/test-data.ext4"
cd "$out/$profile"
cp "$tmp/root.squashfs" "$tmp/test-data.ext4" .
sha256sum root.squashfs test-data.ext4 > SHA256SUMS
if [[ $profile = hardware ]]; then sha256sum hardware.cpio.gz >> SHA256SUMS; fi

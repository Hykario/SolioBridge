#!/bin/sh
# Invoked by the installed p6 init only. Never format, resize or run stock scripts.
set -eu
volume=/dev/mmcblk0p8
root=/run/private/p8
space=$root/bridgemax

# Only called at startup, before any bind mounts, application processes
# or radio setup. Keep the durable request until every change is synced.
finish_reset() {
    test "$space" = /run/private/p8/bridgemax
    test -f "$space/reset-pending" && test ! -L "$space/reset-pending" || exit 1
    test "$(stat -c %u:%h "$space/reset-pending")" = 0:1
    test "$(grep -c ' 259:0 ' /proc/self/mountinfo)" = 1
    test ! -L "$space/app"
    rm -rf /run/private/p8/bridgemax/app
    rm -f "$space/wireless.json" "$space/wireless.json.tmp" \
          "$space/ipv4.json" "$space/ipv4.json.tmp" \
          "$space/ssh.json" "$space/ssh.json.tmp" "$space/ssh.host" "$space/ssh.host.tmp"
    mkdir -m 700 "$space/app"
    chown nobody "$space/app"
    sync
    rm "$space/reset-pending"
    sync
}

# The manager can adopt the identity of this board's unused coordinator.
# Stage only these two small data files in tmpfs. Keep the factory tree private.
stage_radio() {
    stock=$root/.bridge-cube/data
    target=/run/bridge-radio
    for path in "$root/.bridge-cube" "$stock"; do
        [ -d "$path" ] && [ ! -L "$path" ] || return 0
    done
    for name in coordinator_backup.json database.db; do
        [ ! -e "/data/app/z2m/$name" ] || return 0
    done
    for name in coordinator_backup.json nodeDatabase.db; do
        path=$stock/$name
        [ -f "$path" ] && [ ! -L "$path" ] || return 0
        [ "$(stat -c %u:%h "$path")" = 0:1 ] || return 0
        [ "$(stat -c %s "$path")" -lt 65536 ] || return 0
    done
    # This database may have no trailing newline. Never import paired devices.
    [ "$(awk 'NF { n++ } END { print n+0 }' "$stock/nodeDatabase.db")" = 1 ] || return 0
    mkdir -m 700 "$target" || return 1
    cp "$stock/coordinator_backup.json" "$stock/nodeDatabase.db" "$target/" || return 1
    chown root:nobody "$target" "$target"/* || return 1
    chmod 640 "$target"/* || return 1
    chmod 750 "$target"
}

case "$1" in
    start)
        grep -q ' 179:6 / / ro,.* - squashfs ' /proc/self/mountinfo
        test "$(cat /sys/class/block/mmcblk0/size)" = 983040
        test "$(cat /sys/class/block/mmcblk0p8/dev)" = 259:0
        test "$(cat /sys/class/block/mmcblk0p8/start)" = 372884
        test "$(cat /sys/class/block/mmcblk0p8/size)" = 609274
        test -b "$volume"
        test "$(stat -c %t:%T "$volume")" = 103:0
        test "$(grep -c ' 259:0 ' /proc/self/mountinfo)" = 0
        # The ext4 superblock starts at 1024 and its UUID at byte 104.
        id=$(dd if="$volume" bs=1 skip=1128 count=16 2>/dev/null | sha256sum)
        test "${id%% *}" = "$(cat /etc/bridge-web/p8.sha256)"
        mkdir -m 700 /run/private
        mkdir "$root"
        mount -t ext4 -o rw,nodev,nosuid,noexec,noatime,errors=remount-ro "$volume" "$root"
        grep -q " 259:0 / $root rw," /proc/self/mountinfo
        /usr/bin/node /opt/boot-update.cjs recover
        # Keep all factory files out of the application's namespace. In
        # particular, /data/hardware must never come from the factory volume.
        if [ ! -e "$space" ]; then
            mkdir -m 700 "$space"
            mkdir -m 700 "$space/app"
            chown nobody "$space/app"
            echo bridge-mt-v1 >"$space/volume"
            sync
        fi
        test -d "$space" && test ! -L "$space" || exit 1
        test "$(stat -c %u:%a "$space")" = 0:700
        test -f "$space/volume" && test ! -L "$space/volume" || exit 1
        test "$(cat "$space/volume")" = bridge-mt-v1
        if [ -e "$space/reset-pending" ]; then finish_reset; fi
        test -d "$space/app" && test ! -L "$space/app" || exit 1
        test "$(stat -c %u:%a "$space/app")" = "$(id -u nobody):700"
        # No process using persistent data is running during the slot switch.
        /usr/bin/node /opt/boot-update.cjs prepare
        mkdir /data/app
        mount -o bind "$space/app" /data/app
        grep -q ' 259:0 /bridgemax/app /data/app rw,' /proc/self/mountinfo
        su -s /bin/sh nobody -c 'umask 077; test ! -L /data/app/z2m && mkdir -p /data/app/z2m'
        stage_radio || echo "Radio backup unavailable"
        mkdir -m 700 /run/bridge-control
        chown nobody /run/bridge-control
        touch /run/bridge-persistent
        ;;
    watch)
        # The authenticated manager stops its children before signalling.
        # Never execute data from the request directory.
        while [ ! -f /run/bridge-control/reboot ] && [ ! -f /run/bridge-control/factory-reset ]; do
            sleep 1
        done
        if [ -f /run/bridge-control/factory-reset ]; then
            test ! -L /run/bridge-control/factory-reset
            test "$(stat -c %u:%h:%s /run/bridge-control/factory-reset)" = "$(id -u nobody):1:1"
            test ! -e "$space/reset-pending" && test ! -L "$space/reset-pending" || exit 1
            touch "$space/reset-pending"
        fi
        sync
        umount /data/app
        umount "$root"
        sync
        reboot -f
        ;;
    *) exit 1 ;;
esac

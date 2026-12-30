#!/bin/sh
# Invoked by the root supervisor with one accepted TCP socket. Keep the
# account and shell in private mount and network namespaces. In particular
# the gateway and MQTT services trust their own loopback interface.
set -eu
umask 077
for file in passwd group shadow; do
    mount -o bind "/run/ssh/$file" "/etc/$file"
done
mount -t tmpfs -o size=8m,mode=1777,nosuid,nodev tmpfs /tmp
ulimit -c 0
ulimit -n 128
exec /usr/sbin/dropbear -i -E -w -G solio -j -k -T 3 -I 900 \
    -r /run/private/p8/bridgemax/ssh.host "$@"

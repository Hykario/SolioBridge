#!/bin/bash
# Build from the locally tested, project-generated RAM filesystem.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../dev/work/linux/out"
out=$PWD
(cd pcupid && sha256sum -c SHA256SUMS)
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
mkdir "$temp/bridge-z2m"
cd "$temp/bridge-z2m"
gzip -dc "$out/bridge-ram.cpio.gz" | cpio --quiet --no-absolute-filenames -id \
    'opt/node_modules/*' 'usr/bin/node' 'bin/udevadm' 'lib/*.so*' 'usr/lib/*.so*' \
    'etc/ssl/certs/ca-certificates.crt' 'usr/share/icu/*'
install -m 755 "$here/standalone.sh" ./bridge-z2m
install -Dm 755 "$here/udev-info.sh" ./tools/udevadm
install -m 644 "$here/standalone.md" ./README.md
./bridge-z2m --check
cd "$temp"
tar --sort=name --owner=0 --group=0 --mtime=@0 -cf - bridge-z2m | gzip -n > app.tar.gz
cp app.tar.gz "$out/bridge-z2m-arm64.tar.gz.partial"
cmp app.tar.gz "$out/bridge-z2m-arm64.tar.gz.partial"
mv "$out/bridge-z2m-arm64.tar.gz.partial" "$out/bridge-z2m-arm64.tar.gz"
cd "$out"
sha256sum bridge-z2m-arm64.tar.gz > bridge-z2m-arm64.tar.gz.sha256
sha256sum -c bridge-z2m-arm64.tar.gz.sha256

set -eu
(( EUID != 0 )) || exit 20
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=/tmp
if ! command -v mksquashfs >/dev/null && [[ -x "$HOME/bridge-tools/usr/bin/mksquashfs" ]]; then
    export PATH="$HOME/bridge-tools/usr/bin:$PATH"
    export LD_LIBRARY_PATH="$HOME/bridge-tools/lib/x86_64-linux-gnu"
fi
[[ -r firmware/prepare.sh && -r linux/board-root.sh && -r firmware/root.squashfs && -w . ]] || exit 21
for tool in openssl dpkg-deb python3 cmp sha256sum mksquashfs unsquashfs; do
    command -v "$tool" >/dev/null || exit 22
done
python3 -IB -c 'import sys, ssl; assert sys.version_info >= (3,12)' || exit 23
python3 -IB -c 'import os, platform
assert platform.machine() == "x86_64"
assert tuple(map(int, os.confstr("CS_GNU_LIBC_VERSION").split()[1].split("."))) >= (2,38)' || exit 24
python3 -IB -c 'import shutil; assert shutil.disk_usage("/tmp").free >= 320*1024**2' || exit 25
unsquashfs -cat firmware/root.squashfs linuxrc >/dev/null || exit 26
mksquashfs -help 2>&1 | grep -qw xz || exit 26
if (( $# )); then
    bash firmware/prepare.sh "$@" || exit 27
else
    python3 -B linux/panel-voice.py --cache-only || exit 28
    python3 -B linux/radio-pack.py --cache-only || exit 28
fi

#!/bin/bash
# Optional AIC8800D80 USB candidate. No installer or vendor host scripts.
set -euo pipefail
test "$(id -u)" != 0
here=$(cd "$(dirname "$0")" && pwd)
base=$(realpath "$here/../dev/work/linux")
out=$base/out/hardware/aic
kernel=$(realpath "${1:?pass the built hardware kernel directory}")
rev=63985565ce827cf522d42a7c20a07cd40acb8015
repo=$base/aic-usb
if [[ ! -d $repo/.git ]]; then
    git clone --no-checkout https://github.com/shenmintao/aic8800d80.git "$repo"
fi
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
git -c safe.directory="$repo" -C "$repo" archive "$rev" drivers/aic8800 fw/aic8800D80 LICENSE | tar -xf - -C "$temp"
export ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu-
cd "$kernel"
cmp .config "$base/out/hardware/kernel.config"
make -f Makefile -j8 modules
make -f Makefile -j6 M="$temp/drivers/aic8800" CONFIG_AIC_ZLP_QUIRK=n modules
mkdir -p "$out"
for name in aic_load_fw aic8800_fdrv; do
    module=$temp/drivers/aic8800/$name/$name.ko
    test "$(modinfo -F vermagic "$module" | cut -d' ' -f1)" = "$(cat include/config/kernel.release)"
    aarch64-linux-gnu-strip --strip-debug -o "$out/$name.ko" "$module"
done
cp -r "$temp/fw/aic8800D80" "$temp/LICENSE" "$out/"
cd "$out"
sha256sum -- *.ko aic8800D80/* > SHA256SUMS

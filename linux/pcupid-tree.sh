#!/bin/bash
# Run in the configured kernel source directory. Use only in a local build.
set -euo pipefail
out=$(realpath "$1")
board=${2:-no}
vendor=sgs
gpio=drivers/sgs_common/gpio/hal/pcupid/pub/gpio.h
if [[ -f arch/arm64/boot/dts/sstar/pcupid.dtsi ]]; then
    vendor=sstar
    gpio=drivers/sstar/include/pcupid/gpio.h
fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/core.dts" <<DTS
/dts-v1/;
/memreserve/ 0x1006800000 0x00200000;
#include "pcupid.dtsi"
/ {
    #address-cells = <2>;
    #size-cells = <2>;
    model = "Bridge MT experimental RAM test (unverified)";
    compatible = "$vendor,pcupid";
    memory@1000000000 {
        device_type = "memory";
        /* Stock LX_MEM excludes the protected top 5 MiB. */
        reg = <0x10 0 0 0x1fb00000>;
    };
    chosen {
        stdout-path = "serial0:115200n8";
        bootargs = "console=ttyS0,115200n8 rdinit=/init";
    };
};
DTS
cpp -nostdinc -Iinclude -Iarch/arm64/boot/dts/$vendor -Iarch/arm64/boot/dts \
    -Iarch/arm64/boot -Iscripts/dtc/include-prefixes -undef -D__DTS__ \
    -x assembler-with-cpp "$tmp/core.dts" > "$tmp/test.dts"
dtc -q -I dts -O dtb "$tmp/test.dts" -o "$tmp/core.dtb"
# Unverified reference peripherals must never be active in the generated draft.
fdtget -l "$tmp/core.dtb" /soc > "$tmp/nodes"
{
    echo '/ { /delete-node/ aliases; soc {'
    while read -r node; do
        case "$node" in
            gic@16000000|"${vendor}_main_intc"|arch_timer|clocks|fuart0@1F221000|uart8@1F228800) ;;
            "${vendor}_sdmmc0"|"${vendor}_sdmmc1"|emac0|emac1)
                if [[ $board != yes ]]; then echo "/delete-node/ $node;"; fi ;;
            *) echo "/delete-node/ $node;" ;;
        esac
    done < "$tmp/nodes"
    echo '}; };'
    echo '/ { aliases { serial0 = &fuart0; serial8 = &uart8; }; };'
    echo '&uart8 { status = "disabled"; };'
    if [[ $board = yes ]]; then
        for node in ${vendor}_sdmmc0 ${vendor}_sdmmc1 emac0 emac1; do
            echo "&$node { status = \"disabled\"; };"
        done
    fi
} >> "$tmp/test.dts"
dtc -q -I dts -O dtb "$tmp/test.dts" -o "$tmp/test.dtb"
tree="$tmp/test.dtb"
test "$(fdtget -tx "$tree" /memory@1000000000 reg)" = "10 0 0 1fb00000"
test "$(fdtget "$tree" /aliases serial0)" = /soc/fuart0@1F221000
test "$(fdtget "$tree" /soc/uart8@1F228800 status)" = disabled
if [[ $board = yes ]]; then
    test "$(fdtget -l "$tree" /soc | wc -l)" = 10
    for node in ${vendor}_sdmmc0 ${vendor}_sdmmc1 emac0 emac1; do
        test "$(fdtget "$tree" "/soc/$node" status)" = disabled
    done
    test "$(fdtget "$tree" /soc/${vendor}_sdmmc0 bus-width)" = 4
else
    test "$(fdtget -l "$tree" /soc | wc -l)" = 6
fi
test "$(fdtget -l "$tree" /cpus | grep -c '^cpu@')" = 4
cp "$tree" "$out/bridge-mt-draft.dtb"
if [[ $board = yes ]]; then
    # Keep the storage probe separate from the default, inactive tree.
    # The two releases use different driver paths, labels and compatible strings.
    storage="$(dirname "$0")/pcupid-storage.dtsi"
    if [[ $vendor = sstar ]]; then
        sed 's@drivers/sgs_common/@drivers/sstar/@g; s/sgs_sdmmc/sstar_sdmmc/g; s/sgs,padmux/sstar,padmux/g' "$storage" > "$tmp/storage.dtsi"
        storage="$tmp/storage.dtsi"
    fi
    cpp -nostdinc -I. -include "$gpio" \
        -undef -D__DTS__ -x assembler-with-cpp "$storage" >> "$tmp/test.dts"
    probe="$tmp/probe.dtb"
    dtc -q -I dts -O dtb "$tmp/test.dts" -o "$probe"
    test "$(fdtget "$probe" /aliases mmc0)" = /soc/${vendor}_sdmmc0
    fdtget "$probe" /chosen bootargs | grep -qw 'root=/dev/mmcblk0p6'
    test "$(fdtget "$probe" /soc/${vendor}_sdmmc0 status)" = okay
    test "$(fdtget -t bu "$probe" /soc/${vendor}_sdmmc0 ip-order)" = 2
    test "$(fdtget "$probe" /soc/${vendor}_sdmmc0 max-frequency)" = 48000000
    test "$(fdtget -tx "$probe" /soc/padmux schematic)" = \
        "9 79 20306 a 79 20305 b 79 20303 c 79 20304 d 79 20308 e 79 20307"
    for node in ${vendor}_sdmmc1 emac0 emac1 uart8@1F228800; do
        test "$(fdtget "$probe" "/soc/$node" status)" = disabled
    done
    cp "$probe" "$out/bridge-mt-sd-probe.dtb"
fi

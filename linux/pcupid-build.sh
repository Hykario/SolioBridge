#!/bin/bash
# Local cross-build. No flashing or device access.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
base="$here/../dev/work/linux"
sources="$base/sdk/D3-source"
out="$base/out/pcupid"
if [[ ${1:-} = --root-test ]]; then
    shift
    out="$base/out/root-test"
    gateway=yes
    root_test=yes
elif [[ ${1:-} = --virt-gateway ]]; then
    shift
    out="$base/out/pcupid-virt"
    gateway=yes
elif [[ ${1:-} = --board-drivers ]]; then
    shift
    out="$base/out/pcupid-drivers"
    board=yes
fi
mkdir -p "$out"
out=$(realpath "$out")
export ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu-
kernel=b76735d189a29c8068be3e921c4ae8113db76637
drivers=7f37fe20e00b2f0fb3ae07172b4a37079e78777d
unpack() {
    local src
    src=$(realpath "$sources/$1")
    mkdir -p "$3"
    git -c safe.directory="$src" -C "$src" archive "$2" | tar -xf - -C "$3"
}
# The vendor tree contains case-sensitive paths. Use Linux storage.
work="$HOME/bridge-pcupid"
if [[ ${board:-} = yes ]]; then work="$HOME/bridge-pcupid-drivers"; fi
if [[ ${gateway:-} = yes ]]; then work="$HOME/bridge-pcupid-virt"; fi
if [[ ${root_test:-} = yes ]]; then work="$HOME/bridge-pcupid-root-test"; fi
if [[ $# = 0 ]]; then
    mkdir "$work"
    unpack linux-stable "$kernel" "$work"
    unpack sstar_common "$drivers" "$work/drivers/sgs_common"
    cd "$work"
    make pcupid_ssz001a_s01a_defconfig
    scripts/config -e BLK_DEV_INITRD -e RD_GZIP -e DEVTMPFS -e TMPFS -e PROC_FS \
       -e SYSFS -e NET -e UNIX -e IPV6 -e PACKET -e INET \
       -e BINFMT_SCRIPT -e BINFMT_ELF -e FUTEX -e EPOLL -e EVENTFD -e SIGNALFD \
       -e TIMERFD -e INOTIFY_USER -e POSIX_TIMERS -e SERIAL_AMBA_PL011 -e SERIAL_AMBA_PL011_CONSOLE -e ARM_AMBA \
       -e ARM_PSCI_FW -e PRINTK -e TTY -e IKCONFIG -e IKCONFIG_PROC -d SGS_BUILTIN_DTB \
       -e DEVTMPFS_MOUNT -e FILE_LOCKING -e SHMEM -e MULTIUSER -e MEMFD_CREATE -e SYSVIPC \
       -e POSIX_MQUEUE -e UNIX98_PTYS -e PROC_SYSCTL -e ADVISE_SYSCALLS -e COREDUMP -e KALLSYMS \
       -e AIO -e ARM_GIC_V3 -d SOUND -d SGS_SND_SOC -d SGS_AUDIO -d SGS_FLASH \
       -d SGS_FSP_QSPI -d SGS_NOR -d MMC -d MTD -d SGS_USB2_PHY -d USB_SUPPORT \
       -d FB -d SGS_EMAC -d SGS_GMAC -d STMMAC_ETH -d SGS_CPU_FREQ -d CPU_FREQ -d SGS_PMIC \
       -d SGS_WATCHDOG -d SGS_MMAHEAP -d SGS_MIU -d SGS_CRYPTO -d SGS_RNG -d SGS_MSPI -d SGS_VOLTAGE -d SGS_RTC -d SGS_IR \
       -d SGS_PWM -d SGS_CAPTURE -d SGS_KEYPAD -d SGS_I2C -d SGS_TSENSOR -d EXT4_FS \
       -d SQUASHFS -d SCSI -d WIRELESS -d WLAN -d INPUT -d MEDIA_SUPPORT
    make olddefconfig
elif [[ $# = 2 && $1 = --resume ]]; then
    cd "$2"
else
    echo "Usage: bash pcupid-build.sh [--virt-gateway | --board-drivers | --root-test] [--resume configured-source-dir]" >&2
    exit 2
fi
if [[ ${gateway:-} = yes ]]; then
    if [[ ${root_test:-} = yes ]]; then
        scripts/config -e SQUASHFS -e SQUASHFS_ZLIB -e SQUASHFS_XZ
    fi
    scripts/config -e BLK_DEV -e NET_CORE -e VIRTIO_MENU -e VIRTIO_MMIO -e VIRTIO_BLK -e VIRTIO_NET -e EXT4_FS -e PACKET
    make olddefconfig
    for k in VIRTIO_MMIO VIRTIO_BLK VIRTIO_NET EXT4_FS PACKET; do
        grep -qx "CONFIG_$k=y" .config || { echo "Missing $k"; exit 1; }
    done
    if [[ ${root_test:-} = yes ]]; then
        grep -qx 'CONFIG_SQUASHFS_ZLIB=y' .config
        grep -qx 'CONFIG_SQUASHFS_XZ=y' .config
        grep -qx 'CONFIG_DEVTMPFS_MOUNT=y' .config
    fi
fi
for k in ARCH_SGS SGS_UART ARM64 SMP BLK_DEV_INITRD RD_GZIP DEVTMPFS TMPFS PROC_FS SYSFS INET UNIX BINFMT_SCRIPT BINFMT_ELF; do
    grep -qx "CONFIG_$k=y" .config || { echo "Missing $k"; exit 1; }
done
grep -qx 'CONFIG_SGS_CHIP_NAME="pcupid"' .config
forbidden='SGS_BUILTIN_DTB|MTD|SGS_FLASH|SGS_PMIC|SOUND|STMMAC_ETH|SGS_GMAC'
if [[ ${board:-} = yes ]]; then
    scripts/config -e MMC -e MMC_BLOCK -e SGS_SDMMC -e SGS_EMAC -e PHYLIB -e EXT4_FS -d SGS_GMAC -d STMMAC_ETH -d SUPPORT_SDMMC_COMMAND -d SUPPORT_SDMMC_UT_VERIFY
    # The V1.1 p6 superblock uses XZ. The other test roots use gzip.
    squash=(SQUASHFS SQUASHFS_XATTR SQUASHFS_ZLIB SQUASHFS_XZ SQUASHFS_LZ4 SQUASHFS_LZO SQUASHFS_ZSTD)
    for k in "${squash[@]}"; do scripts/config -e "$k"; done
    make olddefconfig
    for k in MMC MMC_BLOCK SGS_SDMMC SGS_EMAC PHYLIB EXT4_FS "${squash[@]}"; do
        grep -qx "CONFIG_$k=y" .config || { echo "Missing $k"; exit 1; }
    done
    forbidden+='|SGS_SELECT_EMMC|SUPPORT_SDMMC_COMMAND|SUPPORT_SDMMC_UT_VERIFY|VIRTIO_BLK|VIRTIO_NET'
else
    forbidden+='|MMC|SGS_SDMMC'
fi
if grep -Eq "^CONFIG_($forbidden)=[ym]" .config; then
    echo "Unexpected board or flash configuration" >&2
    exit 1
fi
# This revision registers a video PLL absent from both PCUPID HAL and clock tree.
clock=drivers/sgs_common/clk/ccf/drv/src/drv_clk_complex.c
if grep -q 'hal_clk_vdecpll_cfg' "$clock"; then
    echo "efd068bdc81787b3d2fd65d011dd1728591cf9ab389c2ef2ade5fd7b06c5a42b  $clock" | sha256sum -c -
    if grep -qi vdecpll arch/arm64/boot/dts/sgs/pcupid-clks.dtsi; then exit 1; fi
    sed -i '1567,1623d;2444,2447d' "$clock"
fi
# The vendor tree explicitly enables writable clock controls in debugfs.
if grep -qx '#define CLOCK_ALLOW_WRITE_DEBUGFS' drivers/clk/clk.c; then
    echo "83518c88093c0e89166d2679824cd30388d887caa0e25b22e6f478cd46326f8e  drivers/clk/clk.c" | sha256sum -c -
    sed -i '/^#define CLOCK_ALLOW_WRITE_DEBUGFS$/d' drivers/clk/clk.c
fi
make -f Makefile -k -j"$(nproc)" vmlinux
if [[ ${board:-} = yes ]]; then
    for symbol in mmc_blk_probe sgs_sdmmc_probe sgs_emac_drv_probe sgs_uart_probe squashfs_read_folio; do
        grep -E " [tT] $symbol$" System.map || { echo "Missing $symbol"; exit 1; }
    done
fi
if [[ ${gateway:-} != yes ]]; then bash "$here/pcupid-tree.sh" "$out" "${board:-no}"; fi
# Use the standard arm64 binary conversion without inserting an EVB DTB.
aarch64-linux-gnu-objcopy -O binary -R .note -R .note.gnu.build-id -R .comment -S vmlinux "$out/Image"
cp .config "$out/kernel.config"
file "$out/Image"
cd "$out"
python3 - <<'PY'
from pathlib import Path
import struct
image = Path("Image").read_bytes()
if image[56:60] != b"ARM\x64" or struct.unpack_from("<Q", image, 16)[0] < len(image):
    raise SystemExit("Unexpected ARM64 Image header")
PY
if [[ ${gateway:-} = yes ]]; then
    sha256sum Image kernel.config > SHA256SUMS
else
    gzip -t ../bridge-ram.cpio.gz
    files=(Image kernel.config bridge-mt-draft.dtb ../bridge-ram.cpio.gz)
    if [[ ${board:-} = yes ]]; then
        bash "$here/pcupid-uimage.sh" "$out"
        files+=(uImage-unsigned)
    fi
    sha256sum "${files[@]}" > SHA256SUMS
fi
sha256sum -c SHA256SUMS

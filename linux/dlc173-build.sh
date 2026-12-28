#!/bin/bash
# Build an offline candidate in a fresh Linux directory. No device I/O.
set -euo pipefail
test "$(id -u)" != 0
here=$(cd "$(dirname "$0")" && pwd)
out=$(realpath "$here/../dev/work/linux/out")
archive=$(realpath "${1:?pass kernel tarball and new Linux directory}")
work=${2:?pass a fresh Linux directory}
echo "20cae8a2524e41170a9929a8023342447f753df3fc2e110299fbd79fd1021d34  $archive" | sha256sum -c -
mkdir "$work"
tar -xzf "$archive" -C "$work"
cd "$work/kernel"
export ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu-
# Carry the tested kernel feature set across SigmaStar's namespace change.
sed 's/CONFIG_SGS/CONFIG_SSTAR/g;s/_SGS/_SSTAR/g' "$out/sd-check/kernel.config" > .config
scripts/config -d SSTAR_VOLTAGE_CTRL
echo 'fd8bd290408b58e8daadba64c47e46b975f4a2bf63261981311a891a839eee5f  drivers/clk/clk.c' | sha256sum -c -
sed -i '/^#define CLOCK_ALLOW_WRITE_DEBUGFS$/d' drivers/clk/clk.c
# The rate callbacks require the vendor cpufreq library even with CPU_FREQ off.
# Leave the clock readable without registering the rate-changing operations.
clock=drivers/sstar/clk/pcupid/hal_complex_clk.c
echo "c06dc86c4d69524f0802873bea4306795d5901a721466caa84d41790871e9300  $clock" | sha256sum -c -
sed -i -E '/^ +\.(round_rate|set_rate) += hal_clk_cpuclk_/d; s/^static (long|int) (hal_clk_cpuclk_(round|set)_rate)/static \1 __maybe_unused \2/' "$clock"
make olddefconfig
bash "$here/pcupid-sd-check.sh" "$PWD"

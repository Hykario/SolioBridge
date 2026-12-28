"""Compare non-secret hardware properties of a RAM test DTB and a board DTB."""

import argparse
from pathlib import Path
import struct
import subprocess


def fdt(tree, node, key, kind="s"):
    p = subprocess.run(["fdtget", "-t", kind, str(tree), node, key],
                       capture_output=True, text=True)
    if p.returncode:
        raise ValueError(f"{tree.name}: {p.stderr.strip()}")
    return p.stdout.strip()


def reservations(tree):
    data = tree.read_bytes()
    magic, size, _, _, offset = struct.unpack_from(">5I", data)
    if magic != 0xD00DFEED or size != len(data):
        raise ValueError("Invalid DTB header")
    result = set()
    while offset + 16 <= size:
        start, length = struct.unpack_from(">QQ", data, offset)
        if not start and not length:
            return result
        result.add((start, length))
        offset += 16
    raise ValueError("Incomplete memory reservation table")


def children(tree, path):
    return subprocess.check_output(["fdtget", "-l", str(tree), path], text=True).split()


def features(tree):
    def prop(node, key, kind="s"):
        return fdt(tree, node, key, kind)

    uart = prop("/aliases", "serial0")
    cpus = sorted(n for n in children(tree, "/cpus") if n.startswith("cpu@"))
    result = {
        "CPU models": tuple(prop("/cpus/" + n, "compatible") for n in cpus),
        "PSCI method": prop("/psci", "method"),
        "serial0 driver": prop(uart, "compatible"),
        "serial0 registers": prop(uart, "reg", "x"),
        "serial0 interrupts": prop(uart, "interrupts", "x"),
        "serial0 digital mux": prop(uart, "digmux", "u"),
        "serial0 status": prop(uart, "status"),
        "timer frequency": prop("/soc/arch_timer", "clock-frequency", "u"),
        "oscillator frequency": prop("/oscillator", "clock-frequency", "u"),
        "in-range reservations": {r for r in reservations(tree) if r[0] < 0x101FB00000},
    }
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path)
    parser.add_argument("--hardware", action="store_true", help="check the LAN RAM image tree")
    args = parser.parse_args()
    out = Path(__file__).resolve().parents[1] / "dev/work/linux/out"
    tree = out / ("hardware/ram/bridge-mt-ram.dtb" if args.hardware else
                  "dlc173-ram/bridge-mt-draft.dtb")
    bootargs = ["console=ttyS0,115200n8", "rdinit=/init"]
    if args.hardware:
        bootargs.extend(["LX_MEM=0x1000000000,0x1FB00000", "cma=2M"])
    actual = features(tree)
    checks = [
        (actual["CPU models"] == ("arm,cortex-a35",) * 4, "CPU topology"),
        (actual["serial0 status"] == "okay", "console disabled"),
        (fdt(tree, "/chosen", "stdout-path") == "serial0:115200n8", "stdout"),
        (fdt(tree, "/chosen", "bootargs").split() == bootargs, "RAM boot arguments"),
        (fdt(tree, "/memory@1000000000", "reg", "x") == "10 0 0 1fb00000", "memory"),
        (actual["in-range reservations"] == {
            (0x1000000000, 0x1000), (0x10063FF000, 0x1000),
            (0x1006400000, 0x40000), (0x1006800000, 0x200000),
        }, "memory reservations"),
    ]
    if args.hardware:
        checks.extend([
            (fdt(tree, "/soc/sstar_sdmmc0", "status") == "disabled", "SD NAND enabled"),
            (fdt(tree, "/soc/emac0", "status") == "okay", "Ethernet disabled"),
            (fdt(tree, "/aliases", "ethernet0") == "/soc/emac0", "Ethernet alias"),
        ])
    else:
        checks.extend([
            (fdt(tree, "/soc/uart8@1F228800", "status") == "disabled", "radio UART"),
            (set(children(tree, "/soc")) == {"arch_timer", "clocks", "sstar_main_intc",
             "gic@16000000", "fuart0@1F221000", "uart8@1F228800"}, "unexpected peripheral set"),
        ])
    for passed, label in checks:
        if not passed:
            raise SystemExit(f"Invalid RAM tree: {label}")
    print("Hardware RAM tree checks passed" if args.hardware else "Draft RAM tree checks passed")
    if args.reference:
        reference = features(args.reference)
        # The SDK additionally reserves 256 KiB for TF-A. Keep it even when
        # the stock DTB omits it. The top 5 MiB is excluded by our RAM limit.
        regions = reference.pop("in-range reservations")
        if regions != actual["in-range reservations"]:
            if regions | {(0x1006400000, 0x40000)} != actual["in-range reservations"]:
                raise SystemExit("Unexpected memory reservation differences")
            print("RAM tree also reserves the SDK's 256 KiB TF-A region")
        if not {(0x101FB00000, 0x400000), (0x101FF00000, 0x100000)} <= reservations(args.reference):
            raise SystemExit("Expected the two stock reservations above 507 MiB")
        actual.pop("in-range reservations")
        differences = [key for key, value in actual.items() if reference[key] != value]
        if differences:
            raise SystemExit("Hardware differences: " + ", ".join(differences))
        print("Selected CPU, clock and serial0 properties match. Stock reservations covered.")
    else:
        print("No physical reference compared")


if __name__ == "__main__":
    main()

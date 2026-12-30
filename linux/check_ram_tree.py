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


def check_optee(tree):
    # V1.1 uses SMC with SPI 31 on the main interrupt controller.
    node = "/firmware/optee"
    if (fdt(tree, node, "compatible") != "linaro,optee-tz"
            or children(tree, "/firmware") != ["optee"]
            or subprocess.check_output(["fdtget", "-d", "okay", tree, node, "status"],
                                       text=True).strip() != "okay"
            or fdt(tree, node, "method") != "smc"
            or fdt(tree, node, "interrupts", "u") != "0 31 1"
            or fdt(tree, node, "interrupt-parent", "x") != fdt(tree, "/soc/gic@16000000", "phandle", "x")):
        raise ValueError("Unexpected Bridge-MT V1.1 OP-TEE configuration")


def pad_table(tree, name, width):
    values = [int(x) for x in fdt(tree, "/soc/" + name, "schematic", "u").split()]
    if not values or len(values) % width:
        raise ValueError(f"Invalid {name} row length")
    return [tuple(values[i:i + width]) for i in range(0, len(values), width)]


def check_board_io(tree, reference, *, diskless):
    for name in ("pad_init", "padmux", "riu-timeout"):
        if fdt(tree, "/soc/" + name, "status") != "okay":
            raise ValueError(f"Disabled {name}")
    # Linux 6.1 allocates one pwmchip number per probe, in tree order.
    # The RGB userspace expects the three channels after PWM0 through PWM5.
    pwms = ["/soc/" + n for n in children(tree, "/soc") if n.startswith("pwm@")]
    channels = [int(fdt(tree, p, "channel", "u")) for p in pwms
                if fdt(tree, p, "status") == "okay"]
    if channels != list(range(9)):
        raise ValueError("Expected PWM channels 0 through 8 in order")
    for name, width in (("padmux", 3), ("pad_init", 5)):
        rows = pad_table(tree, name, width)
        if diskless and any(9 <= row[0] <= 16 for row in rows):
            raise ValueError(f"SD NAND pad in {name}")
        if reference:
            expected = pad_table(reference, name, width)
            if diskless and name == "padmux":
                if [row[0] for row in expected[:8]] != [9, 10, 11, 12, 13, 14, 16, 15]:
                    raise ValueError("Unexpected V1.1 SD NAND pins")
                expected = expected[8:]
            if rows != expected:
                raise ValueError(f"Unexpected {name} changes")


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
    parser.add_argument("--hardware", action="store_true", help="check the diskless V1.1 hardware probe tree")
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
        check_optee(tree)
        check_board_io(tree, args.reference, diskless=True)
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

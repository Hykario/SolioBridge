"""Build a local V1.1 development DTB from the owner's specific stock tree."""

import hashlib
import re
import subprocess
import sys
from pathlib import Path

from check_ram_tree import check_board_io, check_optee, children, fdt, features, reservations


REFERENCE = "5625690595a071816e16b3d7eee8eb2addb7c6f280b185dd3e1dc9a02abd0b35"
SOC = set("""
gic@16000000 sstar_main_intc sstar_pm_main_intc sstar_gpi_intc sstar_pm_gpi_intc
arch_timer clocks riu-timeout gpio padmux pad_init fuart0@1F221000 uart8@1F228800
emac0 emac1 sstar_sdmmc0 sound asoc_sound asoc2_sound asoc3_sound
bach1 bach2 bach3 dummy_codec1 dummy_codec2 dummy_codec3 bach_dma1 bach_dma2 bach_dma3
pwm@0x1F203200 pwm@0x1F203240 pwm@0x1F203280 pwm@0x1F2032C0
pwm@0x1F203400 pwm@0x1F203440 pwm@0x1F203480 pwm@0x1F2034C0 pwm@0x1F203800
msb250x-udc-p0 utmi@0x1f284200 bc@0x1f284400 usbc@0x1f284600 uhc@0x1f284800
utmi@0x1f285200 bc@0x1f285400 usbc@0x1f285600 uhc@0x1f285800
u2phy1@0x1f284200 u2phy2@0x1f285200 sstar-ehci-1
""".split())


def build(reference, dest):
    if hashlib.sha256(reference.read_bytes()).hexdigest() != REFERENCE:
        raise ValueError("Expected the reviewed Bridge-MT V1.1 stock DTB")
    text = subprocess.check_output(["dtc", "-q", "-I", "dtb", "-O", "dts", reference], text=True)
    # Keep numeric phandles from one tree. Avoid mixing vendor DTB revisions.
    text = text.replace("/ {\n", "/memreserve/ 0x1006400000 0x40000;\n/ {\n", 1)
    text = text.replace('model = "PCUPID";', 'model = "Bridge-MT V1.1 hardware test";')
    text = re.sub(r"^\s*operating-points-v2 = .*?;", "", text, flags=re.M)
    text = re.sub(r"^\t(memory|aliases|chosen|__symbols__|opp_table0|reserved-memory) \{.*?^\t\};",
                  "", text, flags=re.M | re.S)
    start = text.index("\n\tsoc {")
    end = text.index("\n\t};", start)
    soc = re.sub(r"^\t\t(\S+) \{.*?^\t\t\};",
                 lambda m: m[0] if m[1] in SOC else "", text[start:end], flags=re.M | re.S)
    # GPIO provides .to_irq, not a DT interrupt domain. Let gpio-keys use
    # gpiod_to_irq instead of the stock dangling interrupt-parent.
    soc = soc.replace("\n\t\tgpio {", "\n\t\tgpio {\n\t\t\tgpio-controller;")
    keys = text[text.index("\n\tgpio-keys {"):]
    keys = re.sub(r"^\s*(interrupt-names|interrupts|interrupt-parent) = .*?;", "", keys, flags=re.M)
    text = text[:text.index("\n\tgpio-keys {")] + keys
    text = text[:start] + soc + text[end:] + """
/ {
    memory@1000000000 {
        device_type = "memory";
        reg = <0x10 0 0 0x1fb00000>;
    };
    aliases {
        console = "/soc/fuart0@1F221000";
        serial0 = "/soc/fuart0@1F221000";
        serial8 = "/soc/uart8@1F228800";
        sdmmc0 = "/soc/sstar_sdmmc0";
        mmc0 = "/soc/sstar_sdmmc0";
        ethernet0 = "/soc/emac0";
        ethernet1 = "/soc/emac1";
    };
    chosen {
        stdout-path = "serial0:115200n8";
        bootargs = "console=ttyS0,115200n8 root=/dev/mmcblk0p6 rootwait rootfstype=squashfs ro init=/linuxrc LX_MEM=0x1000000000,0x1FB00000 cma=2M";
    };
};
"""
    subprocess.run(["dtc", "-q", "-I", "dts", "-O", "dtb", "-o", dest], input=text,
                   text=True, check=True)
    if set(children(dest, "/soc")) != SOC or dest.stat().st_size >= 128 * 1024:
        raise ValueError("Unexpected peripheral list or oversized DTB")
    check_optee(dest)
    check_board_io(dest, reference, diskless=False)
    for node in ("emac0", "emac1", "sstar_sdmmc0", "uart8@1F228800", "msb250x-udc-p0",
                 "sstar-ehci-1", "sound", "gpio", "padmux"):
        if fdt(dest, "/soc/" + node, "status") != "okay":
            raise ValueError(node)
    if reservations(dest) != reservations(reference) | {(0x1006400000, 0x40000)}:
        raise ValueError("RAM reservation mismatch")
    if fdt(dest, "/memory@1000000000", "reg", "x") != "10 0 0 1fb00000":
        raise ValueError("Incorrect memory limit")
    actual = features(dest)
    for key, value in features(reference).items():
        if key != "in-range reservations" and actual[key] != value:
            raise ValueError(key)
    print("Bridge-MT hardware DTB verified against the stock reference")


if __name__ == "__main__":
    build(Path(sys.argv[1]), Path(sys.argv[2]))

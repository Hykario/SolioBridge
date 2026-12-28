"""Read the two factory network addresses in read-only Bridge-MT p7 maintenance."""

import argparse
import json
import os
from pathlib import Path
import re
import time

from bridge_data import START, check_volume, identity
from bridge_flash import stock_hash
from bridge_trial import Console, open_port


def addresses(board, stock, *, first_install=False):
    run = board.shell
    run("grep -q ' 179:7 / / ro,.* - squashfs ' /proc/self/mountinfo && "
        "test \"$(cat /proc/1/comm)\" = sh && "
        "! grep -Eq ' (179:6|259:0) ' /proc/self/mountinfo && "
        "test \"$(cat /sys/class/block/mmcblk0p8/start)\" = 372884 && "
        "test \"$(cat /sys/class/block/mmcblk0p8/size)\" = 609274 && "
        "! pidof tee-supplicant >/dev/null && ! pidof license_storage >/dev/null")
    check_volume(board, identity(stock / "first.img", START))
    run("test -d /run && ! grep -q ' /run ' /proc/mounts && mount -t tmpfs -o size=1m,mode=700 tmpfs /run")
    try:
        run("mount -t ext4 -o ro,noload,nodev,nosuid,noexec /dev/mmcblk0p8 /data")
        try:
            run("grep -q ' 259:0 / /data ro,' /proc/self/mountinfo && "
                "test -d /data/tee/fs && test ! -L /data/tee && test ! -L /data/tee/fs")
            if first_install:
                run("test ! -e /data/bridgemax && test ! -L /data/bridgemax")
            run("LD_LIBRARY_PATH=/usr/lib /usr/bin/tee-supplicant >/run/tee.log 2>&1 & supp=$!")
            try:
                time.sleep(1)
                run('kill -0 "$supp" && pidof tee-supplicant >/dev/null')
                pair = {}
                for device, field in (("eth0", "sta_mac"), ("wlan0", "sap_mac")):
                    # The stock utility needs its companion service and a writable
                    # log in tmpfs. Never block the serial recovery shell on it.
                    run(f"LD_LIBRARY_PATH=/usr/lib /usr/bin/license_storage -r {field} "
                        ">/run/read-mac 2>/dev/null & reader=$!")
                    for _ in range(25):
                        time.sleep(0.2)
                        if not run("pidof license_storage || true"):
                            break
                    else:
                        run('kill "$reader" 2>/dev/null || true')
                        raise TimeoutError("Factory address reader timed out")
                    value = run("cat /run/read-mac").lower()
                    if not re.fullmatch(r"[0-9a-f][048c](:[0-9a-f]{2}){5}", value) or not int(value.replace(":", ""), 16):
                        raise ValueError("Missing or invalid factory MAC")
                    pair[device] = value
                if pair["eth0"] == pair["wlan0"]:
                    raise ValueError("The two factory addresses must differ")
                return pair
            finally:
                run('kill "$supp" 2>/dev/null || true; sleep 1')
        finally:
            run("umount /data && ! grep -q ' 259:0 ' /proc/self/mountinfo")
    finally:
        run("umount /run")


def save(board, stock, digest, *, first_install=False):
    pair = addresses(board, stock, first_install=first_install)
    data = {"stock": digest, **pair}
    with (stock / "factory-macs.json").open("x", encoding="ascii") as output:
        json.dump(data, output)
    print("Both factory addresses verified and saved in the private stock archive.")
    return pair


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True)
    parser.add_argument("stock", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    digest = stock_hash(args.stock)
    if (args.stock / "factory-macs.json").exists():
        parser.error("This archive already has factory addresses")
    with open_port(args.port) as uart:
        console = Console(uart)
        print("Power-cycle the bridge now for read-only p7 maintenance.", flush=True)
        console.boot(recovery=True)
        console.prepare()
        save(console, args.stock, digest)

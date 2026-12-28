"""Read-only inventory of a vendor ZIP or a locally unpacked SDK."""

import argparse
import os
import re
from pathlib import Path, PurePosixPath
from zipfile import ZipFile, BadZipFile


def entries(root):
    if root.is_file():
        with ZipFile(root) as archive:
            for info in archive.infolist():
                if not info.is_dir():
                    yield info.filename.replace("\\", "/"), None
        return
    if not root.is_dir():
        raise ValueError("Expected an SDK directory or a completed ZIP.")
    for parent, dirs, names in os.walk(root, followlinks=False):
        dirs[:] = [
            d
            for d in dirs
            if d not in (".git", ".repo", "node_modules", "local-backups")
            and not (Path(parent) / d).is_symlink()
        ]
        for name in names:
            path = Path(parent) / name
            if path.is_file() and not path.is_symlink():
                yield path.relative_to(root).as_posix(), path


def inspect(root):
    root = root.resolve(strict=True)
    found = {
        k: []
        for k in (
            "arm64_kernel",
            "pcupid_soc",
            "board_examples",
            "pinmux",
            "bridge_mt_candidates",
            "uart8_references",
            "storage_references",
            "bluetooth_references",
            "kernel_archives",
            "other_archives",
            "unsafe_zip_names",
        )
    }
    for rel, path in entries(root):
        lower = rel.lower()
        name = PurePosixPath(lower).name
        if not path and (
            lower.startswith("/")
            or re.match("[a-z]:", lower)
            or ".." in PurePosixPath(lower).parts
        ):
            found["unsafe_zip_names"].append(rel)
            continue
        if lower.endswith(
            (
                ".tar",
                ".tar.gz",
                ".tar.xz",
                ".tgz",
                ".tar.bz2",
                ".zip",
                ".7z",
                ".tar.zst",
            )
        ):
            key = (
                "kernel_archives"
                if re.search(r"kernel|linux[-_]?6", lower)
                else "other_archives"
            )
            found[key].append(rel)
        if lower.endswith("arch/arm64/makefile"):
            found["arm64_kernel"].append(rel)
        if not lower.endswith((".dts", ".dtsi")):
            continue
        if name == "pcupid.dtsi":
            found["pcupid_soc"].append(rel)
        if "pcupid" in lower and lower.endswith(".dts"):
            found["board_examples"].append(rel)
        if "pcupid" in lower and "padmux" in lower:
            found["pinmux"].append(rel)
        data = ""
        if path and path.stat().st_size < 3000000:
            data = path.read_text(encoding="utf-8", errors="replace")
        board = bool(
            re.search(
                r"(?<![a-z0-9])bridge[-_ ]?mt(?![a-z0-9])", name + " " + data, re.I
            )
        )
        if board:
            found["bridge_mt_candidates"].append(rel)
        if board or re.search("pcupid|ssd2355", lower + " " + data, re.I):
            for key, pattern in (
                ("uart8_references", r"\b(?:ttyS8|(?:uart|serial)[_-]?8)\b"),
                ("storage_references", r"sd[_-]?nand|sdhci|sdmmc|mmc@"),
                (
                    "bluetooth_references",
                    r"bluetooth|bt[_-](?:en|reset|wake)|hci[_-]uart",
                ),
            ):
                if re.search(pattern, data, re.I):
                    found[key].append(rel)
    return found


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("sdk", type=Path)
    args = cli.parse_args()
    try:
        result = inspect(args.sdk)
    except (OSError, BadZipFile, ValueError) as e:
        cli.error(str(e))
    if args.sdk.is_file():
        print(
            "ZIP names only. Nested archives and file contents were not opened or verified."
        )
    for k, paths in result.items():
        print(f"{k}: {len(paths)}")
        for path in sorted(paths)[:12]:
            print("  " + ascii(path))
    if result["unsafe_zip_names"]:
        raise SystemExit("Unsafe ZIP paths present. Do not extract this archive.")
    print("Inventory only. A matching name does not prove that a board will boot.")

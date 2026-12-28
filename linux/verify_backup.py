"""Compare two complete, independently acquired offline files. Never read a live device."""

import argparse
import hashlib
from pathlib import Path
import stat


def verify(first: Path, second: Path, expected_bytes: int):
    if expected_bytes <= 0 or expected_bytes % 512:
        raise ValueError(
            "Provide the reader-reported logical capacity in bytes, in whole 512-byte sectors."
        )
    for p in (first, second):
        info = p.lstat()
        if (
            not stat.S_ISREG(info.st_mode)
            or p.is_symlink()
            or info.st_size != expected_bytes
        ):
            raise ValueError(
                "Both inputs must be regular files of the reported capacity."
            )
    if first.samefile(second):
        raise ValueError("Supply two different files.")
    digest = hashlib.sha256()
    nonblank = False
    with first.open("rb") as left, second.open("rb") as right:
        pos = 0
        while pos < expected_bytes:
            size = min(1024 * 1024, expected_bytes - pos)
            a, b = left.read(size), right.read(size)
            if len(a) != size or len(b) != size or a != b:
                raise ValueError(
                    f"Short read or mismatch in block beginning at byte {pos}."
                )
            if not nonblank and a.count(0) + a.count(255) != len(a):
                nonblank = True
            digest.update(a)
            pos += size
        if left.read(1) or right.read(1):
            raise ValueError("File grew during comparison.")
    if not nonblank:
        raise ValueError("Suspicious blank image.")
    return digest.hexdigest()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("first", type=Path)
    cli.add_argument("second", type=Path)
    cli.add_argument(
        "--bytes", type=int, required=True, help="Reader-reported logical byte count"
    )
    args = cli.parse_args()
    try:
        print("Matching SHA-256", verify(args.first, args.second, args.bytes))
    except (OSError, ValueError) as e:
        cli.error(str(e))
    print(
        "Matching files do not establish bootability, completeness outside the logical disk or restorability."
    )

"""Stage the same runtime files as the desktop installer or the virtual lab."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil

from overlay import LAB_ASSETS

REPO = Path(__file__).resolve().parents[1]


def components(repo: Path, *, private: bool) -> dict[str, str]:
    if private:
        return json.loads((repo / "installer/firmware.json").read_bytes())
    return {
        "board-init": "linuxrc",
        "board-selftest.sh": "opt/board-selftest.sh",
        "soliobridge.png": "opt/soliobridge.png",
        **{name: f"opt/{name}" for name in LAB_ASSETS},
    }


def install(repo: Path, root: Path, *, private: bool) -> str:
    """Return a build fingerprint covering each installed path, mode and file."""
    root = root.resolve()
    paths = components(repo, private=private)
    if not paths or len(set(paths.values())) != len(paths):
        raise ValueError("Missing or duplicate runtime destinations")
    special = {
        "matter.mjs": repo / "dev/work/linux/matter/matter.mjs",
        "soliobridge.png": repo / "docs/assets/icon.png",
    }
    digest = hashlib.sha256()
    for name, relative in sorted(paths.items()):
        src = special.get(name, repo / "linux" / name)
        dest = root / relative
        if Path(name).name != name or src.is_symlink() or not src.is_file():
            raise ValueError(f"Invalid runtime input {name}")
        if (
            Path(relative).as_posix() != relative
            or Path(relative).anchor
            or not dest.is_relative_to(root)
            or dest.resolve() != dest
        ):
            raise ValueError(f"Invalid runtime destination {relative}")
        mode = 0o755 if name == "board-init" or name.endswith(".sh") else 0o644
        # Replace an existing base file without modifying any hard-linked peer.
        dest.unlink(missing_ok=True)
        shutil.copyfile(src, dest)
        dest.chmod(mode)
        digest.update(f"{relative}\0{mode:o}\0".encode())
        with dest.open("rb") as stream:
            digest.update(hashlib.file_digest(stream, "sha256").digest())
    return digest.hexdigest()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--private", action="store_true")
    args = parser.parse_args()
    marker = "etc/bridge-stock-root" if args.private else "etc/bridge-board"
    if (
        os.geteuid() == 0
        or not Path(marker).is_file()
        or Path("etc/bridge-web").exists()
    ):
        parser.error("Run as a regular user inside an unprovisioned staging root.")
    print(install(REPO, Path.cwd(), private=args.private))

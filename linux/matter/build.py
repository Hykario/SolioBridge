"""Reproduce the pinned Matter worker and exercise it on simulated IP."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "linux/matter"
OUTPUT = ROOT / "dev/work/linux/matter/matter.mjs"
PIN = SOURCE / "SHA256SUMS"


def build(update_pin=False):
    node, npm = shutil.which("node"), shutil.which("npm")
    if not node or not npm or not subprocess.check_output([node, "--version"]).startswith(b"v24."):
        raise SystemExit("Use Node.js 24 and npm to build and test Matter.")
    with tempfile.TemporaryDirectory(prefix="solio-matter-") as directory:
        work = Path(directory)
        for source in [*SOURCE.glob("*.mjs"), SOURCE / "package.json", SOURCE / "package-lock.json",
                       ROOT / "tests/test_matter.mjs", ROOT / "licensing/matter/NOTICES.txt"]:
            shutil.copyfile(source, work / source.name)
        subprocess.run([npm, "ci", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=work, check=True)
        subprocess.run([node, "build.mjs"], cwd=work, check=True)
        subprocess.run([node, "build.mjs", "--test"], cwd=work, check=True)
        subprocess.run([node, "--max-old-space-size=128", "--max-semi-space-size=2", "--optimize-for-size",
                        "check.mjs"], cwd=work, env={**os.environ, "HOME":directory}, timeout=90, check=True)
        bundle = (work / "matter.mjs").read_bytes()
        checksum = f"{hashlib.sha256(bundle).hexdigest()}  matter.mjs\n".encode()
        if update_pin:
            PIN.write_bytes(checksum)
        elif not PIN.is_file() or PIN.read_bytes() != checksum:
            raise SystemExit("Matter worker changed. Review the inputs before rebuilding with --update-pin.")
        OUTPUT.parent.mkdir(parents=True, exist_ok=True)
        pending = OUTPUT.with_suffix(".tmp")
        pending.write_bytes(bundle)
        os.replace(pending, OUTPUT)
        print(f"Verified Matter worker: {OUTPUT} ({OUTPUT.stat().st_size} bytes)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--update-pin", action="store_true", help="replace the reviewed worker checksum")
    build(parser.parse_args().update_pin)

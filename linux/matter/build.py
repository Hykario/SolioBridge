"""Reproduce the optional Matter module and exercise it on simulated IP."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "linux/matter"
OUTPUT = ROOT / "dev/work/linux/matter/matter.mjs"


def build():
    node, npm = shutil.which("node"), shutil.which("npm")
    if not node or not npm or not subprocess.check_output([node, "--version"]).startswith(b"v24."):
        raise SystemExit("Use Node.js 24 and npm to build and test Matter.")
    with tempfile.TemporaryDirectory(prefix="solio-matter-") as directory:
        work = Path(directory)
        for source in [*SOURCE.glob("*.mjs"), SOURCE / "package.json", SOURCE / "package-lock.json",
                       ROOT / "tests/test_matter.mjs"]:
            shutil.copyfile(source, work / source.name)
        subprocess.run([npm, "ci", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=work, check=True)
        subprocess.run([node, "build.mjs"], cwd=work, check=True)
        subprocess.run([node, "build.mjs", "--test"], cwd=work, check=True)
        subprocess.run([node, "--max-old-space-size=128", "--max-semi-space-size=2", "--optimize-for-size",
                        "check.mjs"], cwd=work, env={**os.environ, "HOME":directory}, timeout=90, check=True)
        OUTPUT.parent.mkdir(parents=True, exist_ok=True)
        pending = OUTPUT.with_suffix(".tmp")
        shutil.copyfile(work / "matter.mjs", pending)
        os.replace(pending, OUTPUT)
        print(f"Verified optional Matter bundle: {OUTPUT} ({OUTPUT.stat().st_size} bytes)")


if __name__ == "__main__":
    build()

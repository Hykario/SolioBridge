"""Use the same unprivileged Linux image builder from Windows and Linux."""

import ipaddress
from pathlib import Path
import subprocess
import sys


class BuildError(RuntimeError):
    """An actionable error suitable for display without private command output."""


def _run(command, **kwargs):
    try:
        return subprocess.run(
            command,
            capture_output=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            **kwargs,
        )
    except subprocess.TimeoutExpired:
        raise BuildError(
            "Builder timed out. Check the Linux installation and free space."
        ) from None
    except OSError:
        raise BuildError(
            "Cannot start the builder. Check Bash or install WSL with Ubuntu 24.04."
        ) from None


def builder_options() -> list[str]:
    if sys.platform != "win32":
        return ["Linux"] if sys.platform == "linux" else []
    try:
        result = _run(["wsl.exe", "--list", "--quiet"], timeout=15)
    except BuildError:
        return []
    if result.returncode:
        return []
    encoding = "utf-16-le" if b"\0" in result.stdout else "utf-8"
    names = result.stdout.decode(encoding, "replace").lstrip("\ufeff").splitlines()
    return [s.strip() for s in names if s.strip() and not s.strip().startswith("-")]


# Use a fixed script on stdin, with paths carried only as positional arguments.
# Codes belong to preflight. Failures inside prepare.sh are handled separately.
_SCRIPT = b"""set -eu
(( EUID != 0 )) || exit 20
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=/tmp
if ! command -v mksquashfs >/dev/null && [[ -x "$HOME/bridge-tools/usr/bin/mksquashfs" ]]; then
    export PATH="$HOME/bridge-tools/usr/bin:$PATH"
    export LD_LIBRARY_PATH="$HOME/bridge-tools/lib/x86_64-linux-gnu"
fi
[[ -r firmware/prepare.sh && -r linux/board-root.sh && -r firmware/root.squashfs && -w . ]] || exit 21
for tool in openssl dpkg-deb python3 cmp sha256sum mksquashfs unsquashfs; do
    command -v "$tool" >/dev/null || exit 22
done
python3 -IB -c 'import sys, ssl; assert sys.version_info >= (3,12)' || exit 23
python3 -IB -c 'import os, platform
assert platform.machine() == "x86_64"
assert tuple(map(int, os.confstr("CS_GNU_LIBC_VERSION").split()[1].split("."))) >= (2,38)' || exit 24
python3 -IB -c 'import shutil; assert shutil.disk_usage("/tmp").free >= 320*1024**2' || exit 25
unsquashfs -cat firmware/root.squashfs linuxrc >/dev/null || exit 26
mksquashfs -help 2>&1 | grep -qw xz || exit 26
if (( $# )); then
    bash firmware/prepare.sh "$@" || exit 27
else
    python3 -B linux/panel-voice.py --cache-only || exit 28
    python3 -B linux/radio-pack.py --cache-only || exit 28
fi
"""

_ERRORS = {
    20: "Use a regular Linux account. For imported WSL distributions, create a user with UID 1000.",
    21: "Extract the complete project into a writable folder accessible from Linux.",
    22: "Install python3, openssl, dpkg, diffutils, coreutils and squashfs-tools in Linux.",
    23: "Install Linux Python 3.12 or newer with SSL support.",
    24: "Select x86-64 Linux with glibc 2.38 or newer, such as Ubuntu 24.04.",
    25: "Free at least 320 MiB in the Linux /tmp directory.",
    26: "Check the bundled root.squashfs and install squashfs-tools with XZ support.",
    27: "Image preparation failed. Check the stock capture, package downloads and available disk space.",
    28: "Cannot verify build packages. Check Internet access and cached .deb and .apk files in dev/work/linux.",
}


def _build(builder, root, *args):
    if not root.is_absolute() or builder not in builder_options():
        raise BuildError(
            "Choose an available Linux builder and an absolute project path."
        )
    command = []
    if sys.platform == "win32":
        command = ["wsl.exe", "--distribution", builder, "--cd", str(root)]
        # Imported distributions may start as root even with a regular user.
        who = _run(
            command
            + [
                "--exec",
                "/bin/bash",
                "-c",
                "if (( UID )); then id -un; else id -un 1000; fi",
            ],
            timeout=30,
        )
        if who.returncode or not who.stdout.strip():
            raise BuildError(_ERRORS[20])
        command.extend(
            ["--user", who.stdout.decode("utf-8", "replace").strip(), "--exec"]
        )
    result = _run(
        command + ["/bin/bash", "--noprofile", "--norc", "-s", "--", *args],
        cwd=root,
        input=_SCRIPT,
        timeout=1800 if args else 360,
    )
    if result.returncode:
        raise BuildError(
            _ERRORS.get(
                result.returncode, "Check the Linux builder and project folder."
            )
        )


def preflight(builder: str, root: Path) -> None:
    """Check Linux and cache pinned packages before opening a device or archive."""
    _build(builder, root)


def prepare(builder: str, root: Path, stock: Path, release: Path, address: str) -> None:
    """Build from this unit's two verified captures into a new private archive."""
    try:
        ip = ipaddress.IPv4Address(address)
        if not ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_unspecified:
            raise ValueError
    except ValueError:
        raise BuildError("Use the bridge's private LAN IPv4 address.") from None
    base = root.resolve() / "dev/local-backups"
    if (
        base.resolve() != base
        or not stock.is_dir()
        or release.exists()
        or release.is_symlink()
        or not stock.resolve().is_relative_to(base)
        or not release.resolve().is_relative_to(base)
    ):
        raise BuildError(
            "Use a stock folder and a new release folder inside dev/local-backups."
        )
    args = [
        path.resolve().relative_to(root.resolve()).as_posix() for path in (stock, release)
    ]
    _build(builder, root, *args, str(ip))

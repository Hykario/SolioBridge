"""Prepare desktop installers, signed firmware and sources on the offline signing host."""

import argparse
from contextlib import contextmanager, ExitStack
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile


EXE = "SolioBridge-Installer.exe"
LINUX = "SolioBridge-Installer-linux-x64.tar.gz"
SOURCES = "SolioBridge-Third-Party-Sources.tar"
SUMS = "SHA256SUMS"
ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dev/work/linux/distribution"
ARCHIVE = "SolioBridge-BridgeMT-V1.1.tar.gz"
MANIFEST = "SolioBridge-BridgeMT-V1.1.json"
# Both checkouts contain these public inputs. Never export the full GitLab tree.
PUBLIC = (".gitignore", ".gitattributes", "README.md", "CHANGELOG.md", "LICENSE", "firmware", "linux", "docs",
          "installer", "licensing", "tests", "ci/.gitattributes", "ci/build-windows.sh",
          "ci/prepare_release.py", "ci/runtime.py", "ci/sign-update.cjs", "ci/test_prepare_release.py",
          "ci/test_sign_update.cjs", "ci/test-package.cjs")


class ReleaseError(RuntimeError):
    """Only fixed messages, never credentials, server responses or command output."""


@contextmanager
def artifacts(folder, extra=()):
    # Upload from the same handles used for verification, even on a retry.
    with ExitStack() as stack:
        files = {}
        for name in (EXE, SOURCES, *extra, SUMS):
            path = folder / name
            if not path.is_file() or path.resolve() != path:
                raise ReleaseError("Missing or redirected release artifact.")
            files[name] = stack.enter_context(path.open("rb"))
        if files[EXE].read(2) != b"MZ":
            raise ReleaseError("Invalid installer executable.")
        try:
            with tarfile.open(fileobj=files[SOURCES], mode="r:") as archive:
                notice = archive.next()
                if not notice or not notice.isfile() or notice.name != "licensing/NOTICE.txt" or not notice.size:
                    raise ReleaseError("Missing third-party source notice.")
        except tarfile.TarError:
            raise ReleaseError("Invalid third-party source archive.") from None

        digests = {}
        for name in (EXE, SOURCES, *extra):
            stream = files[name]
            stream.seek(0)
            digests[name] = hashlib.file_digest(stream, "sha256").hexdigest()
        expected = "".join(f"{digest}  {name}\n" for name, digest in digests.items()).encode()
        if files[SUMS].read(len(expected) + 1) != expected:
            raise ReleaseError("Invalid release checksum manifest.")
        digests[SUMS] = hashlib.sha256(expected).hexdigest()
        for stream in files.values():
            stream.seek(0)
        yield files, digests


def git(*args):
    return subprocess.run(["git", *args], cwd=ROOT, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, check=True).stdout.strip()


def reviewed_tree(tag, index):
    if not re.fullmatch(r"v(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}", tag, re.ASCII):
        raise ReleaseError("Expected a stable vMAJOR.MINOR.PATCH tag.")
    if git("diff", "--name-only", "--") or (not index and git("diff", "--cached", "--name-only")):
        raise ReleaseError("Review and commit tracked changes or use --index with a fully staged tree.")
    if git("ls-files", "-ci", "--exclude-standard", "--", *PUBLIC):
        raise ReleaseError("Remove private or ignored files from the tracked public inputs.")
    tree = git("write-tree") if index else git("rev-parse", "HEAD^{tree}")
    if git("tag", "--list", tag) and git("rev-parse", "refs/tags/" + tag + "^{tree}") != tree:
        raise ReleaseError("The existing release tag points to a different source tree.")
    return tree.decode("ascii")


def archive_update(folder, tree, tag, files):
    # A tree and a fixed timestamp omit private commit metadata and make retries reproducible.
    archive = folder / ARCHIVE
    # Do not let a Windows checkout convert scripts to CRLF in the Linux source archive.
    git("-c", "core.autocrlf=false", "-c", "core.eol=lf", "archive",
        "--format=tar.gz", "--mtime=2000-01-01T00:00:00Z", "--prefix=SolioBridge/",
        "--output=" + str(archive), tree, "--", *PUBLIC)
    if not 0 < archive.stat().st_size <= 128 * 1024**2:
        raise ReleaseError("The update archive exceeds the bridge download limit.")
    with tarfile.open(archive, "r:gz") as update, tarfile.open(fileobj=files[SOURCES], mode="r:") as sources:
        for item in update:
            if not (item.isfile() or item.isdir()) or item.name.split("/", 1)[0] != "SolioBridge":
                raise ReleaseError("Unexpected update archive entry or symbolic link.")

        def contents(name):
            return update.extractfile("SolioBridge/" + name).read()

        updater = contents("linux/updates.cjs")
        if f'version: "{tag}",'.encode() not in updater:
            raise ReleaseError("The release tag must match the firmware update policy.")
        pin = contents("linux/update-key.pub")
        installer = files[EXE].read()
        frontend = "licensing/base/FRONTEND-NOTICES.txt"
        matter = "licensing/matter/NOTICES.txt"
        def verify_installer(binary):
            if not pin or pin not in binary or updater in binary or any(
                    contents(name) not in binary for name in (frontend, matter)):
                raise ReleaseError("Rebuild the desktop installers with the reviewed pin and notices.")
        verify_installer(installer)
        with tarfile.open(folder / LINUX, "r:gz") as linux:
            verify_installer(linux.extractfile("SolioBridge-Installer").read())
        for name in ("licensing/NOTICE.txt", frontend, matter, "installer/Cargo.lock", "linux/package-lock.json",
                     "linux/matter/package-lock.json",
                     "licensing/alpine/sources.tsv", "licensing/zigbee.tsv"):
            if sources.extractfile(name).read() != contents(name):
                raise ReleaseError("Rebuild the third-party sources for this version.")
        firmware = contents("firmware/root.squashfs")
        checksum = hashlib.sha256(firmware).hexdigest()
        if contents("firmware/SHA256SUMS") != f"{checksum}  root.squashfs\n".encode():
            raise ReleaseError("Invalid public firmware checksum.")


def sign_update(tag, folder, key):
    # Use the exact reviewed LF bytes, including scripts, regardless of checkout settings.
    with tempfile.TemporaryDirectory(dir=folder.parent) as tmp:
        with tarfile.open(folder / ARCHIVE, "r:gz") as update:
            update.extractall(tmp, filter="data")
        # Build dependencies stay off the signing host. The signer checks the
        # worker bytes against the checksum from the reviewed Git archive.
        worker = Path(tmp) / "SolioBridge/dev/work/linux/matter/matter.mjs"
        worker.parent.mkdir(parents=True)
        shutil.copyfile(DIST.parent / "matter/matter.mjs", worker)
        subprocess.run(["node", "ci/sign-update.cjs", tag, str(folder), key],
                       cwd=Path(tmp) / "SolioBridge", check=True)


def prepare(tag, key, *, index=False):
    tree = reviewed_tree(tag, index)
    if key != "-":
        path = Path(key).resolve(strict=True)
        if not path.is_file() or path.is_relative_to(ROOT):
            raise ReleaseError("Keep the offline private key outside this checkout.")
        key = str(path)
    dest = DIST.parent / "release" / tag
    if dest.exists() or dest.resolve() != dest:
        raise ReleaseError("Use a new, unredirected release folder. Existing releases are never replaced.")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        folder = Path(tmp) / tag
        folder.mkdir()
        for name in (EXE, SOURCES, SUMS, LINUX):
            src = DIST / name
            if not src.is_file() or src.resolve() != src:
                raise ReleaseError("Missing or redirected release artifact.")
            shutil.copyfile(src, folder / name)
        sidecar = DIST / (LINUX + ".sha256")
        if not sidecar.is_file() or sidecar.resolve() != sidecar:
            raise ReleaseError("Missing or redirected Linux checksum.")
        with (folder / LINUX).open("rb") as stream:
            linux_digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if sidecar.read_bytes() != f"{linux_digest}  {LINUX}\n".encode():
            raise ReleaseError("Invalid Linux installer checksum.")
        with artifacts(folder) as (files, digests):
            archive_update(folder, tree, tag, files)
        sign_update(tag, folder, key)
        del digests[SUMS]
        digests[LINUX] = linux_digest
        for name in (ARCHIVE, MANIFEST, f"SolioBridge-{tag}.sbu"):
            with (folder / name).open("rb") as stream:
                digests[name] = hashlib.file_digest(stream, "sha256").hexdigest()
        signed = json.loads((folder / MANIFEST).read_bytes())
        if (signed["tag"] != tag or signed["archive"] != ARCHIVE or signed["sha256"] != digests[ARCHIVE]
                or signed["size"] != (folder / ARCHIVE).stat().st_size):
            raise ReleaseError("The signed manifest does not describe this archive.")
        (folder / SUMS).write_bytes("".join(f"{h}  {name}\n" for name, h in digests.items()).encode())
        folder.rename(dest)
    return dest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag", help="stable release tag pinned in linux/updates.cjs")
    parser.add_argument("key", help="offline Ed25519 PEM file outside the checkout, or - for stdin")
    parser.add_argument("--index", action="store_true", help="archive a reviewed Git index before committing")
    args = parser.parse_args()
    try:
        print("Verified release assets in", prepare(args.tag, args.key, index=args.index))
    except ReleaseError as exc:
        raise SystemExit(str(exc)) from None
    except (OSError, ValueError, KeyError, tarfile.TarError, subprocess.CalledProcessError):
        raise SystemExit("Check Git, Node.js, the signing key and the release inputs.") from None

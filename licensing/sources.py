"""Verify the public inputs and assemble the matching third-party source archive."""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
import csv
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
import tomllib
from urllib.request import urlopen

if __package__:
    from .assets import verify
    from .alpine import notices
else:
    from assets import verify
    from alpine import notices

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "dev/work/licensing"
BUNDLE = "SolioBridge-Third-Party-Sources.tar"
EXE = "SolioBridge-Installer.exe"
BASE = "0901776ff29c6bb3a973154ba884b908d735cf4fa9e3cfc70ebdbb52799449fe"
APORTS = "https://gitlab.alpinelinux.org/alpine/aports/-/archive"
DISTFILES = "https://distfiles.alpinelinux.org/distfiles/v3.23"
# Files carried in the companion archive in addition to the upstream sources.
# Keep this explicit. Never archive the working tree or download cache.
PUBLIC = (
    "licensing/NOTICE.txt", "LICENSE", "licensing/README.md",
    "licensing/base/README.md", "licensing/base/alpine.tsv", "licensing/base/npm.tsv",
    "licensing/base/NOTICES.txt",
    "licensing/base/frontend.tsv", "licensing/base/FRONTEND-NOTICES.txt",
    "licensing/alpine/sources.tsv", "licensing/alpine/NOTICES.txt", "licensing/zigbee.tsv",
    "licensing/matter/NOTICES.txt", "linux/matter/package-lock.json",
    "licensing/assets/NOTICES.txt", "licensing/assets/README.md",
    "licensing/assets/dnsmasq-2.91-r1-source.tar",
    "installer/licenses/THIRD-PARTY-NOTICES.txt", "installer/licenses/crates.tsv",
    "linux/Inter-LICENSE.txt", "linux/package-lock.json", "installer/Cargo.lock",
    "licensing/texts/Apache-2.0.txt", "licensing/texts/MPL-2.0.txt",
    "licensing/texts/GPL-2.txt", "licensing/texts/LGPL-2.txt",
    "licensing/texts/LGPL-2.1.txt", "licensing/texts/LGPL-3.txt",
)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path, algorithm="sha256"):
    with path.open("rb") as f:
        return hashlib.file_digest(f, algorithm).hexdigest()


def rows(name):
    with (ROOT / name).open(encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f, delimiter="\t"))


@dataclass(frozen=True)
class Source:
    name: str
    checksum: str
    url: str

    def __post_init__(self):
        parts = self.name.split("/")
        require(all(re.fullmatch(r"[a-zA-Z0-9_+.-]+", x) and not x.startswith(".")
                    for x in parts), "Invalid source path")
        require(re.fullmatch(r"[0-9a-f]{64}(?:[0-9a-f]{64})?", self.checksum),
                f"Bad checksum for {self.name}")

    def check(self, path):
        algorithm = "sha512" if len(self.checksum) == 128 else "sha256"
        require(digest(path, algorithm) == self.checksum, f"Source mismatch for {self.name}")


# The classic frontend pins a prebuilt package on a branch. Include the
# original author's corresponding Git tree, including tests and build inputs.
BOOTSTRAP_REVISION = "706eb18f052447353ebeb6781b2c0f5a67a8fa08"
BOOTSTRAP_SOURCE = Source(
    f"react-jsonschema-form-{BOOTSTRAP_REVISION}.tar.gz",
    "4b2723e0f601216f820c9370f8b4063644115abdd590dc6ca6984181ec57daff",
    f"https://codeload.github.com/nurikk/react-jsonschema-form/tar.gz/{BOOTSTRAP_REVISION}",
)


def alpine_packages():
    result = {}
    for row in rows("licensing/base/alpine.tsv"):
        key = row["origin"]
        value = row["commit"], row["version"]
        require(result.setdefault(key, value) == value, f"Inconsistent versions for {key}")
    return result


def alpine_sources():
    packages = alpine_packages()
    recipes = {f"{p}-{rev}.tar.gz": f"{APORTS}/{rev}/aports-{rev}.tar.gz?path=main/{p}"
               for p, (rev, _) in packages.items()}
    for row in rows("licensing/alpine/sources.tsv"):
        name = row["path"]
        if "/" in name:
            origin, filename = name.split("/")
            require(origin in packages, f"Unexpected distfile {name}")
            expected = f"{DISTFILES}/{filename}"
        else:
            expected = recipes.pop(name, None)
        require(row["url"] == expected, f"Check Alpine source {name}")
        yield Source("aports/" + name, row["sha512"], expected)
    require(not recipes, "Incomplete Alpine recipes")


def check_recipes(cache):
    # Read APKBUILD as data. Never shell-source upstream build scripts.
    found = {}
    for name, (rev, version) in alpine_packages().items():
        prefix = f"/main/{name}/"
        with tarfile.open(cache / "aports" / f"{name}-{rev}.tar.gz") as t:
            files = {m.name.split(prefix, 1)[1]: t.extractfile(m).read()
                     for m in t if m.isfile() and prefix in m.name}
        recipe = files["APKBUILD"].decode()
        ver, rel = version.rsplit("-r", 1)
        require(f"pkgver={ver}\n" in recipe and f"pkgrel={rel}\n" in recipe,
                f"Recipe does not match {name} {version}")
        sums = re.findall(r"^([0-9a-f]{128})  (\S+)$", recipe, re.M)
        require(sums or name == "alpine-base", f"Missing checksums in {name}")
        for checksum, filename in sums:
            if filename in files:
                require(hashlib.sha512(files[filename]).hexdigest() == checksum,
                        f"Incorrect patch in {name}")
            else:
                found[f"{name}/{filename}"] = checksum
    expected = {r["path"]: r["sha512"] for r in rows("licensing/alpine/sources.tsv")
                if "/" in r["path"]}
    require(found == expected, "Alpine distfiles differ from the build recipes")


def crates():
    lock = tomllib.loads((ROOT / "installer/Cargo.lock").read_text(encoding="utf-8"))
    locked = {(r["name"], r["version"]): r.get("checksum") for r in lock["package"]}
    for row in rows("installer/licenses/crates.tsv"):
        name, version = row["name"], row["version"]
        require(locked.get((name, version)) == row["sha256"], f"Check Cargo.lock for {name}")
        file = f"{name}-{version}.crate"
        yield Source(f"crates/{file}", row["sha256"], f"https://static.crates.io/crates/{name}/{file}")


def zigbee_sources():
    lock = json.loads((ROOT / "linux/package-lock.json").read_bytes())["packages"]
    gpl = {r["package"]: r for r in rows("licensing/base/npm.tsv")
           if r["license"].startswith("GPL")}
    for row in rows("licensing/zigbee.tsv"):
        name, version = row["name"], row["version"]
        repo, rev = row["repository"], row["commit"]
        meta = gpl.pop(name)
        require(meta["version"] == lock[f"node_modules/{name}"]["version"] == version
                and meta["repository"] == f"https://github.com/{repo}/tree/{rev}"
                and re.fullmatch(r"[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+", repo)
                and re.fullmatch("[a-f0-9]{40}", rev), f"Check npm source for {name}")
        file = f"{name}-{version}.tar"
        if name == "zigbee2mqtt-frontend":
            yield Source(file, row["sha256"], f"https://github.com/{repo}.git")
        else:
            yield Source(file + ".gz", row["sha256"], f"https://codeload.github.com/{repo}/tar.gz/{rev}")
    require(not gpl, "Missing npm source")


def matter_sources():
    # build.mjs derives this list from the worker's actual esbuild inputs.
    # Two versions of some nested dependencies contribute code to the bundle.
    packages = json.loads((ROOT / "linux/matter/package-lock.json").read_bytes())["packages"]
    locked = {(path.rsplit("node_modules/", 1)[-1], p["version"]): p
              for path, p in packages.items() if path}
    text = (ROOT / "licensing/matter/NOTICES.txt").read_text(encoding="utf-8")
    entries = re.findall(r"^(@\S+) (\S+) \((\S+)\)$", text, re.M)
    # esbuild is a host tool. No @noble/ciphers files survive bundling.
    expected = {key for key in locked if key[0] not in {"esbuild", "@noble/ciphers"}
                and not key[0].startswith("@esbuild/")}
    require(expected and {(name, version) for name, version, _ in entries} == expected,
            "Incomplete Matter notices")
    for name, version, license in entries:
        pkg = locked[name, version]
        require(re.fullmatch(r"@(matter|noble)/[a-z-]+", name)
                and pkg["license"] == license and license in {"Apache-2.0", "MIT"},
                f"Check Matter dependency {name} {version}")
        scope, package = name[1:].split("/")
        file = f"{package}-{version}.tgz"
        url = f"https://registry.npmjs.org/{name}/-/{file}"
        require(pkg["resolved"] == url and pkg["integrity"].startswith("sha512-"),
                f"Check Matter source {name} {version}")
        checksum = base64.b64decode(pkg["integrity"][7:], validate=True)
        require(len(checksum) == 64, f"Bad Matter checksum for {name}")
        yield Source(f"matter/{scope}-{file}", checksum.hex(), url)


def custom_frontend_package():
    # This dependency is a tarball URL in pnpm-lock.yaml without a content pin.
    row, = [r for r in rows("licensing/base/frontend.tsv") if r["package"] == "@rjsf/bootstrap-5"]
    require(row["version"] == "4.2.0" and row["license"] == "MIT"
            and row["url"] == "https://raw.githubusercontent.com/nurikk/fileshare/"
                               "24cc560af13696739235a902c6846361243e42f9/rjsf-bootstrap-5-4.2.0.tgz"
            and row["integrity"].startswith("sha256-"), "Review the custom frontend package")
    checksum = base64.b64decode(row["integrity"][7:], validate=True).hex()
    return Source(f"rjsf-bootstrap-5-{row['version']}.tgz", checksum, row["url"])


def check_custom_frontend(cache):
    root = f"react-jsonschema-form-{BOOTSTRAP_REVISION}/"
    base = root + "packages/bootstrap-5/"
    with tarfile.open(cache / BOOTSTRAP_SOURCE.name) as repo, \
            tarfile.open(cache / custom_frontend_package().name) as package:
        # Compare as data only. No package scripts run and no map paths are
        # written to disk.
        files = {m.name[len(base):]: repo.extractfile(m).read()
                 for m in repo if m.isfile() and m.name.startswith(base)}
        for name in ("package.json", "README.md"):
            require(files[name] == package.extractfile("package/" + name).read(),
                    f"Bootstrap 5 fork differs from packaged {name}")
        license_text = repo.extractfile(root + "LICENSE.md").read().decode().strip()
        require(license_text in (ROOT / "licensing/base/FRONTEND-NOTICES.txt").read_text(encoding="utf-8"),
                "Missing Bootstrap 5 repository license")
        maps = [m for m in package if m.isfile() and m.name.endswith(".js.map")]
        require(len(maps) == 5, "Review Bootstrap 5 build outputs")
        for member in maps:
            data = json.load(package.extractfile(member))
            sources = dict(zip(data["sources"], data["sourcesContent"], strict=True))
            require(len(sources) == len(data["sources"]) == 29, f"Review {member.name}")
            for path, text in sources.items():
                require(path.startswith("../src/") and files.get(path[3:]) == text.encode(),
                        f"Bootstrap 5 source mismatch in {member.name} for {path}")


def frontend(source, output, folder):
    # The upstream .gitattributes excludes all files from generated downloads.
    # Override it in a temporary bare repository, never in the working tree.
    row = next(r for r in rows("licensing/zigbee.tsv") if r["name"] == "zigbee2mqtt-frontend")
    rev = row["commit"]
    repo = folder / "upstream.git"
    subprocess.run(["git", "clone", "--bare", "--depth=1", "--single-branch", "--branch",
                    row["version"], source.url, repo], check=True)
    git = ["git", "-c", "core.autocrlf=false", "--git-dir=" + str(repo)]
    require(subprocess.check_output([*git, "rev-parse", "HEAD"]).decode().strip() == rev,
            "Frontend tag has changed")
    (repo / "info/attributes").write_bytes(b"* -export-ignore\n")
    subprocess.run([*git, "archive", "--format=tar", "--prefix=zigbee2mqtt-frontend-" + rev + "/",
                    "--output=" + str(output), rev], check=True)


def check_javascript(cache):
    for source in zigbee_sources():
        with tarfile.open(cache / source.name) as t:
            package, = [m for m in t if m.name.count("/") == 1 and m.name.endswith("/package.json")]
            meta = json.load(t.extractfile(package))
            root = package.name.rsplit("/", 1)[0]
            paths = {m.name[len(root) + 1:] for m in t if m.isfile() and m.name.startswith(root + "/")}
            require(source.name.startswith(f"{meta['name']}-{meta['version']}.tar")
                    and "LICENSE" in paths and paths & {"pnpm-lock.yaml", "package-lock.json"}
                    and any(p.startswith(("lib/", "src/")) and p.endswith((".ts", ".tsx")) for p in paths),
                    f"Incomplete sources in {source.name}")
    text = (ROOT / "licensing/matter/NOTICES.txt").read_text(encoding="utf-8")
    for source in matter_sources():
        with tarfile.open(cache / source.name) as t:
            meta = json.load(t.extractfile("package/package.json"))
            license_text = t.extractfile("package/LICENSE").read().decode().strip()
            require(source.name == f"matter/{meta['name'][1:].replace('/', '-')}-{meta['version']}.tgz"
                    and f"{meta['name']} {meta['version']} ({meta['license']})\n" in text
                    and license_text and license_text in text
                    and any(m.isfile() and m.name.startswith("package/src/") and m.name.endswith(".ts")
                            for m in t), f"Incomplete sources or notices for {source.name}")


def obtain(source, cache, offline):
    target = cache / source.name
    require(target.resolve() == target, f"Redirected cache file {source.name}")
    if not target.exists():
        require(not offline, f"Missing cached source {source.name}")
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
            output = Path(tmp) / "download"
            if source.url.endswith(".git"):
                frontend(source, output, Path(tmp))
            else:
                for attempt in range(3):
                    try:
                        with urlopen(source.url, timeout=90) as response, output.open("wb") as out:
                            shutil.copyfileobj(response, out)
                        break
                    except OSError:
                        if attempt == 2:
                            raise
                        time.sleep(2 ** attempt)
            source.check(output)
            output.replace(target)
    else:
        source.check(target)


def plan():
    verify.verify_source()
    verify.verify_payload(None)
    require(digest(ROOT / "firmware/root.squashfs") == BASE, "Review the new firmware image")
    for name in PUBLIC:
        path = ROOT / name
        require(path.resolve() == path and path.is_file() and path.stat().st_size, f"Check {name}")
    inputs = [*alpine_sources(), *zigbee_sources(), *matter_sources(),
              custom_frontend_package(), BOOTSTRAP_SOURCE, *crates()]
    require(len({x.name.casefold() for x in inputs}) == len(inputs), "Duplicate sources")
    return inputs


def write_archive(output, files):
    with tarfile.open(output, "w", format=tarfile.GNU_FORMAT) as tar:
        for name, path in files:
            info = tarfile.TarInfo(name)
            info.size = path.stat().st_size
            with path.open("rb") as f:
                tar.addfile(info, f)


def prepare(dist, files, release):
    dist.mkdir(exist_ok=True, parents=True)
    manifest = dist / "SHA256SUMS"
    if release:
        exe = dist / EXE
        require(exe.resolve() == exe and manifest.resolve() == manifest, "Redirected release file")
        first = f"{digest(exe)}  {EXE}\n".encode()
        existing = manifest.read_bytes()
        require(existing == first or (existing.startswith(first) and re.fullmatch(
            rb"[0-9a-f]{64}  SolioBridge-Third-Party-Sources\.tar\n", existing[len(first):])),
            "Incorrect Windows installer checksum")
    with tempfile.TemporaryDirectory(dir=dist) as scratch:
        tar = Path(scratch) / BUNDLE
        write_archive(tar, files)
        checksum = digest(tar)
        tar.replace(dist / BUNDLE)
        if release:
            temp = Path(scratch) / "SHA256SUMS"
            temp.write_bytes(first + f"{checksum}  {BUNDLE}\n".encode())
            temp.replace(manifest)
    print(f"{checksum}  {BUNDLE}")


def verified_files(inputs, cache, offline):
    with ThreadPoolExecutor(max_workers=5) as pool:
        list(pool.map(lambda item: obtain(item, cache, offline), inputs))
    check_recipes(cache)
    check_javascript(cache)
    check_custom_frontend(cache)
    require(notices.generate(cache) == (ROOT / "licensing/alpine/NOTICES.txt").read_bytes(),
            "Regenerate and review the Alpine notices")
    return [(n, ROOT / n) for n in PUBLIC] + [(s.name, cache / s.name) for s in inputs]


def build_windows(dist, inputs, cache, offline):
    # Keep incomplete builds separate from the last successful distribution.
    dist.mkdir(exist_ok=True, parents=True)
    env = os.environ.copy()
    if offline:
        env["CARGO_NET_OFFLINE"] = "true"
    with tempfile.TemporaryDirectory(dir=dist) as scratch:
        folder = Path(scratch)
        with ThreadPoolExecutor(max_workers=1) as pool:
            files = pool.submit(verified_files, inputs, cache, offline)
            subprocess.run(["pwsh", "-NoProfile", "-File", "installer/package.ps1",
                            "-Distribution", scratch], cwd=ROOT, env=env, check=True)
            prepare(folder, files.result(), True)
        for name in (EXE, BUNDLE, "SHA256SUMS"):
            (folder / name).replace(dist / name)
    print(f"Verified installer and sources in {dist}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, help="also check the EXE and extend its SHA256SUMS here")
    parser.add_argument("--build-windows", action="store_true",
                        help="build and test the installer alongside source verification (requires --dist and pwsh)")
    parser.add_argument("--cache", type=Path, default=CACHE, help="directory for verified upstream downloads")
    parser.add_argument("--offline", action="store_true", help="use only previously verified downloads")
    parser.add_argument("--check", action="store_true", help="check the public manifests without downloads")
    args = parser.parse_args()
    if args.build_windows and (not args.dist or args.check):
        parser.error("--build-windows requires --dist and cannot be used with --check")
    inputs = plan()
    if args.check:
        require(not args.dist, "Cannot package in check mode")
        print(f"Checked manifests for {len(inputs)} third-party source inputs")
        return
    cache = args.cache.resolve()
    if args.build_windows:
        build_windows(args.dist.resolve(), inputs, cache, args.offline)
    else:
        files = verified_files(inputs, cache, args.offline)
        prepare(args.dist.resolve() if args.dist else CACHE, files, args.dist is not None)


if __name__ == "__main__":
    main()

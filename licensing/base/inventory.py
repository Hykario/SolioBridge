"""Audit only the pinned public base. Never mount or run firmware or install APKs."""
import argparse
import base64
import csv
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
IMAGE = REPO / "firmware/root.squashfs"
IMAGE_SHA = "03f84e339ffb923a6bcc0eeda0d2762bc0c19eabb63c00e30b607b5226a4a73e"


def ensure(ok, text):
    if not ok:
        raise ValueError(text)


def data(path):
    return json.loads((REPO / "linux" / path).read_bytes())


def recipe(origin, commit):
    ensure(re.fullmatch(r"[a-z0-9+._-]+", origin), "Invalid aports origin")
    ensure(re.fullmatch(r"[0-9a-f]{40}", commit), "Missing aports revision")
    return f"https://gitlab.alpinelinux.org/alpine/aports/-/tree/{commit}/main/{origin}"


def alpine(root, cache):
    # The APK database only tracks the minirootfs. The other packages were
    # extracted selectively by overlay.py and hardware_root.py without apk add.
    packages = []
    installed = (root / "lib/apk/db/installed").read_text(encoding="utf-8")
    mini = cache / "root.tar.gz"
    ensure(hashlib.sha256(mini.read_bytes()).hexdigest() ==
           "3f1bd6811370264cc363bb991ff15ac67621b239ea6e25ff2eb22af3d0641473",
           "Expected the Alpine 3.23.8 aarch64 minirootfs from linux/lab.py")
    with tarfile.open(mini) as origin:
        for member in origin:
            if not member.isfile() or member.name.removeprefix("./") in {"etc/group", "etc/passwd"}:
                continue
            target = root / member.name
            ensure(target.resolve().is_relative_to(root) and not target.is_symlink()
                   and target.read_bytes() == origin.extractfile(member).read(),
                   f"Alpine minirootfs mismatch at {member.name}")
    for entry in installed.strip().split("\n\n"):
        row = dict(line.split(":", 1) for line in entry.splitlines() if ":" in line)
        packages.append((row["P"], row["V"], row["L"], row["o"], row["c"],
                         recipe(row["o"], row["c"]), "minirootfs", "-"))
    inputs = data("apks.json") | data("hardware-apks.json")
    for filename, digest in sorted(inputs.items()):
        ensure(Path(filename).name == filename, "Invalid APK filename")
        raw = (cache / filename).read_bytes()
        ensure(hashlib.sha256(raw).hexdigest() == digest, f"Unexpected APK: {filename}")
        with tarfile.open(fileobj=io.BytesIO(raw), ignore_zeros=True) as apk:
            info = apk.extractfile(".PKGINFO").read().decode().splitlines()
            meta = dict(line.split(" = ", 1) for line in info if " = " in line)
            ensure(f"{meta['pkgname']}-{meta['pkgver']}.apk" == filename, "Wrong package")
            count = 0
            for member in apk:
                if not member.isfile() or not member.name.startswith(("usr/", "etc/", "bin/", "sbin/", "lib/")):
                    continue
                target = root / member.name
                ensure(target.resolve().is_relative_to(root), f"Invalid file: {member.name}")
                if target.is_file() and not target.is_symlink():
                    ensure(target.read_bytes() == apk.extractfile(member).read(),
                           f"{filename} differs from image at {member.name}")
                    count += 1
        if not count:
            # The portable profile omits mke2fs and its config, but retains
            # e2fsprogs-libs and libcom_err from the same source package.
            ensure(meta["pkgname"] == "e2fsprogs", f"No match: {filename}")
            continue
        origin, commit = meta["origin"], meta["commit"]
        packages.append((meta["pkgname"], meta["pkgver"], meta["license"], origin,
                         commit, recipe(origin, commit), filename, count))
    return as_tsv(("package", "version", "license", "origin", "commit", "recipe",
                   "input", "matched_regular_files"), packages)


def as_tsv(header, rows):
    output = io.StringIO()
    writer = csv.writer(output, delimiter="\t", lineterminator="\n")
    writer.writerow(header)
    writer.writerows(sorted(rows))
    return output.getvalue()


def extract(temp):
    ensure(hashlib.sha256(IMAGE.read_bytes()).hexdigest() == IMAGE_SHA,
           "Review the public image and its source inputs before updating the pin")
    root = Path(temp) / "image"
    subprocess.run(["unsquashfs", "-no-xattrs", "-no-progress", "-strict-errors",
                    "-d", str(root), "-excludes", str(IMAGE), "dev/console"],
                   check=True, stdout=subprocess.DEVNULL)
    return root


# The classic frontend has only a release tag. The other three npm
# distributions also have provenance metadata naming a Git commit.
with (HERE.parent / "zigbee.tsv").open(encoding="utf-8", newline="") as stream:
    SOURCE_REVISIONS = {(row["name"], row["version"]): row["commit"]
                        for row in csv.DictReader(stream, delimiter="\t")}
SUPPLEMENTS = [
    ("Font Awesome Free 6.6.0, fonts and CSS in zigbee2mqtt-frontend",
     "FortAwesome/Font-Awesome/6.6.0/LICENSE.txt",
     "9b914eae88817d63b576eab5aafde7068c7a1abae125d7cdfb034f1da43a9afc"),
    ("Font Awesome Free 7.3.1, icons and code in zigbee2mqtt-windfront",
     "FortAwesome/Font-Awesome/7.3.1/LICENSE.txt",
     "20c6f40715a567c97b80f6944beb8bb325835cab47ea7dcab89ee3b8e077eced"),
    ("Noto Sans Regular 2.015 in zigbee2mqtt-windfront",
     "notofonts/latin-greek-cyrillic/4bc63d7ebca1faed49c6c685f380ba0abc2c1941/OFL.txt",
     "cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a"),
    ("Bootstrap 5.3.2 CSS in zigbee2mqtt-frontend",
     "twbs/bootstrap/v5.3.2/LICENSE",
     "3d0b0c88216e4752b9afd3d24e36faaf27873b5a45a61458bb3c83e794c26832"),
    ("React in zigbee2mqtt-frontend",
     "facebook/react/v18.2.0/LICENSE",
     "52412d7bc7ce4157ea628bbaacb8829e0a9cb3c58f57f99176126bc8cf2bfc85"),
    ("React in zigbee2mqtt-windfront",
     "facebook/react/v19.3.1/LICENSE",
     "da6d3703ed11cbe42bd212c725957c98da23cbff1998c05fa4b3d976d1a58e93"),
]


def source_link(meta):
    repo = meta["repository"]
    if isinstance(repo, dict):
        repo = repo["url"]
    repo = re.sub(r"^.*github\.com[:/]", "", repo).rstrip("/").removesuffix(".git")
    ensure(re.fullmatch(r"[\w.-]+/[\w.-]+", repo), f"Invalid repository: {repo}")
    url = f"https://github.com/{repo}"
    revision = SOURCE_REVISIONS.get((meta["name"], meta["version"]))
    return f"{url}/tree/{revision}" if revision else url


def check_gpl_package(directory, row):
    """Compare the deployed files, including compiled JS, to the locked npm distribution."""
    from urllib.request import urlopen
    ensure(row["resolved"].startswith("https://registry.npmjs.org/"), "Unexpected registry")
    with urlopen(row["resolved"], timeout=60) as response:
        data = response.read()
    ensure(row["integrity"] == "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode(),
           f"npm integrity check failed for {directory.name}")
    if directory.name != "zigbee2mqtt-frontend":
        name, version = directory.name, row["version"]
        url = f"https://registry.npmjs.org/-/npm/v1/attestations/{name}@{version}"
        with urlopen(url, timeout=30) as response:
            attestation, = [a for a in json.load(response)["attestations"]
                            if "slsa.dev" in a["predicateType"]]
        # Compare registry metadata. This is not a signature validation.
        statement = json.loads(base64.b64decode(attestation["bundle"]["dsseEnvelope"]["payload"]))
        inputs = statement["predicate"]["buildDefinition"]["resolvedDependencies"]
        ensure(any(item["digest"].get("sha512") == hashlib.sha512(data).hexdigest()
                   for item in statement["subject"])
               and any(item["digest"].get("gitCommit") == SOURCE_REVISIONS[name, version]
                       for item in inputs), f"Review provenance for {name} {version}")
    expected = {p.relative_to(directory).as_posix() for p in directory.rglob("*")
                if p.is_file() and "node_modules" not in p.relative_to(directory).parts}
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        for member in archive:
            if not member.isfile():
                continue
            rel = member.name.removeprefix("package/")
            if rel not in expected and rel.endswith((".d.ts", ".map")):
                continue
            path = directory / rel
            ensure(rel in expected and path.resolve().is_relative_to(directory)
                   and path.read_bytes() == archive.extractfile(member).read(),
                   f"Unexpected npm content in {directory.name}/{rel}")
            expected.remove(rel)
    ensure(not expected, f"Extra files in {directory.name}")


def bundled_npm(root):
    app = root / "opt"
    modules = app / "node_modules"
    lock = data("package-lock.json")["packages"]
    shipped = {m.parent.relative_to(app).as_posix() for m in modules.rglob("package.json")
               if re.fullmatch(r"(?:node_modules/(?:@[^/]+/)?[^/]+/)+",
                               m.parent.relative_to(app).as_posix() + "/")}
    ensure(shipped == set(lock) - {""}, "npm package paths differ from the lockfile")
    records, notices = [], {}
    for rel in sorted(shipped):
        directory = app / rel
        meta = json.loads((directory / "package.json").read_bytes())
        name, version = meta["name"], meta["version"]
        ensure(name == rel.split("node_modules/")[-1] and version == lock[rel]["version"],
               f"Version or name mismatch for {rel}")
        license_id = meta.get("license")
        if isinstance(license_id, dict):
            license_id = license_id["type"]
        ensure(license_id == lock[rel].get("license"), f"License mismatch for {rel}")
        if (name, version) == ("glossy", "0.1.7"):
            # This package's manifest omits the license. Its file contains
            # the standard MIT grant, condition and warranty disclaimer.
            content = (directory / "LICENSE").read_bytes()
            ensure(hashlib.sha256(content).hexdigest() ==
                   "8d4ab740fa4971845020ca8e1d859591d8f4653ba321d56127bcad47a7043ce8",
                   "Review the glossy license")
            license_id = "MIT"
        ensure(license_id, f"Missing license for {rel}")
        if license_id.startswith("GPL"):
            ensure((name, version) in SOURCE_REVISIONS, f"No pinned source for {rel}")
            check_gpl_package(directory, lock[rel])
        paths = []
        for f in sorted(directory.iterdir()):
            if f.is_file() and re.search(r"licen[cs]|copying|notice|copyright", f.name, re.I):
                label = f"{name} {version} | {f.name}"
                notices.setdefault(f.read_bytes(), set()).add(label)
                paths.append(f.name)
        ensure(paths, f"Missing notice in {rel}")
        records.append((name, version, license_id, "/" + str(directory.relative_to(root)),
                        ", ".join(paths), source_link(meta)))
    inter = (app / "Inter-LICENSE.txt").read_bytes()
    ensure(inter == (REPO / "linux/Inter-LICENSE.txt").read_bytes(), "Inter notice changed")
    notices[inter] = {"Inter | /opt/Inter-LICENSE.txt"}
    return as_tsv(("package", "version", "license", "directory", "notices", "repository"),
                  records), notices


def render_notices(notices):
    from urllib.request import urlopen
    output = [
        "SolioBridge public firmware — JavaScript packages and fonts",
        f"Base image SHA-256 {IMAGE_SHA}",
        "Original npm license and notice files are under /opt/node_modules in the image.",
        "Identical texts appear once below. See licensing/base/npm.tsv for every location.",
        "glossy 0.1.7 carries the MIT terms in LICENSE despite omitting the manifest field.",
        "The alphabetical package list is followed by selected bundled frontend notices.",
        "See licensing/base/alpine.tsv for the separate Alpine package inventory.",
        "This document does not supply corresponding source or all system notices.",
        "",
    ]
    blocks = sorted((sorted(names), text) for text, names in notices.items())
    for name, location, digest in SUPPLEMENTS:
        url = "https://raw.githubusercontent.com/" + location
        with urlopen(url, timeout=30) as response:
            text = response.read()
        ensure(hashlib.sha256(text).hexdigest() == digest, f"License changed for {name}")
        blocks.append(([name, url], text))
    for labels, text in blocks:
        output.extend(["=" * 72, *labels, "", text.decode("utf-8").strip(), ""])
    return "\n".join(line.rstrip() for line in "\n".join(output).splitlines()) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="replace generated inventories")
    parser.add_argument("--cache", type=Path, default=REPO / "dev/work/linux",
                        help="public Alpine APK directory")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        root = extract(temp)
        npm, notices = bundled_npm(root)
        artifacts = {"alpine.tsv": alpine(root, args.cache), "npm.tsv": npm,
                     "NOTICES.txt": render_notices(notices)}
        for name, content in artifacts.items():
            dest = HERE / name
            if args.write:
                dest.write_text(content, encoding="utf-8", newline="\n")
            else:
                ensure(content == dest.read_text(encoding="utf-8"), f"Out of date: {name}")
            print(f"{name} | {len(content.splitlines())} lines")


if __name__ == "__main__":
    main()

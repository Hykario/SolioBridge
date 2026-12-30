"""Collect notices from the exact distfiles verified by licensing/sources.py."""
from concurrent.futures import ThreadPoolExecutor
import csv
import hashlib
from pathlib import Path
import re
import tarfile

HERE = Path(__file__).resolve().parent
HEAD = """SolioBridge public firmware — Alpine Linux 3.23 (aarch64)

See licensing/base/alpine.tsv for the package versions, subpackages and declared
licenses. The following texts are from the upstream archives. A source tree can
have additional licenses for files outside the installed components. Equivalent
notices are grouped. The complete files, including per-file copyright headers,
are in the matching SolioBridge-Third-Party-Sources.tar under aports/.
The GNU libraries are dynamically linked in the Linux system. Their source,
build recipes and patches are included there. You may modify and replace them
and reverse engineer for debugging such changes under their respective terms.
For Mosquitto we use the Eclipse Public License 2.0 option.
"""
TOP = re.compile(r"(?:licen[cs]e|notice|copyright|copying|authors|epl-v20|edl-v10)(?:$|[-.])", re.I)
EXTRA = {
    "util-linux": {"libblkid/COPYING", "libmount/COPYING", "libuuid/COPYING"},
    "ca-certificates": {"c_rehash.c", "certdata.txt"},
    "sqlite": {"sqlite3.c"},
}
# These packages are made entirely from aports or plain service/protocol lists.
RECIPE_ONLY = {"alpine-keys", "alpine-base", "alpine-baselayout"}


def sections(origin, path):
    # Use the seekable decompressor for local files. The streaming tar reader
    # repeatedly copies large decompressed buffers when skipping GCC sources.
    with tarfile.open(path, "r:*") as archive:
        for member in archive:
            if not member.isfile():
                continue
            name = member.name.removeprefix("./").partition("/")[2]
            header = origin in {"bluez", "pcsc-lite"} and name.endswith((".c", ".h"))
            special = name in EXTRA.get(origin, ())
            if not (header or special or ("/" not in name and TOP.match(name))):
                continue
            f = archive.extractfile(member)
            data = f.read(16384 if header or name in {"sqlite3.c", "certdata.txt"} else -1)
            if name == "certdata.txt":
                data = data.split(b"BEGINDATA", 1)[0]
            if header or name in {"c_rehash.c", "sqlite3.c"}:
                if name == "sqlite3.c":
                    data = data[data.index(b"** The author disclaims"):].split(b"*/", 1)[0]
                else:
                    data = data.split(b"*/", 1)[0] + b"*/"
                if header and not re.search(b"redistribution and use|permission is hereby|ISC License|BSD-|SPDX-License-Identifier: MIT", data, re.I):
                    continue
            try:
                content = data.decode("utf-8-sig")
            except UnicodeDecodeError:
                content = data.decode("latin-1")
            if content.strip():
                # Render Markdown headings as plain text in the combined notice.
                if name.endswith(".md"):
                    content = re.sub(r"(?m)^=+\r?\n", "", content)
                yield name, "\n".join(line.rstrip().expandtabs() for line in content.strip().splitlines())


def scan(item):
    path, rel, checksum = item
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha512").hexdigest() != checksum:
            raise ValueError(f"Unverified distfile {rel}")
    origin = rel.split("/")[0]
    return rel, origin, list(sections(origin, path))


def generate(cache):
    inputs = []
    with (HERE / "sources.tsv").open(encoding="utf-8") as f:
        for row in csv.DictReader(f, delimiter="\t"):
            rel = row["path"]
            if "/" not in rel or not rel.endswith((".gz", ".xz", ".bz2", ".tgz")):
                continue
            inputs.append((cache / "aports" / rel, rel, row["sha512"]))
    texts = {}
    seen = set()
    # map yields in manifest order even when smaller archives finish first.
    with ThreadPoolExecutor(max_workers=3) as pool:
        for rel, origin, entries in pool.map(scan, inputs):
            for name, body in entries:
                texts.setdefault(body, []).append(f"{rel} — {name}")
                seen.add(origin)
    with (HERE.parent / "base/alpine.tsv").open(encoding="utf-8") as f:
        missing = {row["origin"] for row in csv.DictReader(f, delimiter="\t")} - seen - RECIPE_ONLY
        if missing:
            raise ValueError(f"Missing notices for {sorted(missing)}")
    output = [HEAD]
    for body, names in texts.items():
        output.extend(["=" * 76, *names, "", body, ""])
    return "\n".join(output).encode("utf-8")


if __name__ == "__main__":
    (HERE / "NOTICES.txt").write_bytes(generate(HERE.parents[1] / "dev/work/licensing"))

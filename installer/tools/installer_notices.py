#!/usr/bin/env python3
"""Build standalone desktop installer notices from the exact Cargo dependency graph.

Python 3.11+. From the repository root, prepare Cargo's cache with
cargo fetch --locked --manifest-path installer/Cargo.toml
then run python -B installer/tools/installer_notices.py --check.

On a Linux host, offline cargo metadata also reads host dependencies. Fetch
the whole lockfile before selecting the platform graphs for the notices.

After a lockfile change, review new crates for bundled code, fonts, data
and attribution before running without --check and reviewing both diffs.
Both modes are offline. For a toolchain change, review the standard library
and runtime manifests, update their pins and run with --refresh-runtime
to fetch the upstream texts. Recheck copyright and version lines below.
"""
import argparse
import collections
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import tarfile
import tomllib
from urllib.request import urlopen


INSTALLER = Path(__file__).resolve().parents[1]
OUT = INSTALLER / "licenses" / "THIRD-PARTY-NOTICES.txt"
SOURCES = INSTALLER / "licenses" / "crates.tsv"
TARGETS = ("x86_64-pc-windows-gnu", "x86_64-unknown-linux-gnu",
           "aarch64-apple-darwin", "x86_64-apple-darwin")
APPLE_MIT = {"block2", "dispatch", "dispatch2", "objc-sys", "objc2", "objc2-app-kit",
             "objc2-core-foundation", "objc2-core-graphics", "objc2-encode", "objc2-foundation"}
RUNTIME_HEADER = "=== Additional licenses and Windows runtime notices ==="
RUNTIME_SHA256 = "eaec53219db8f613762d9ecbf11686f836adfe9d5ba8109982ce69653da7036e"

# Non-Cargo texts and runtime inputs. Use only authoritative upstream files.
BASE_URLS = {
    "Mozilla Public License 2.0": "https://www.mozilla.org/media/MPL/2.0/index.815ca599c9df.txt",
    "Apache License 2.0": "https://www.apache.org/licenses/LICENSE-2.0.txt",
    "Boost Software License 1.0": "https://www.boost.org/LICENSE_1_0.txt",
    "MinGW-w64 runtime": "https://raw.githubusercontent.com/mingw-w64/mingw-w64/v14.0.0/COPYING.MinGW-w64-runtime/COPYING.MinGW-w64-runtime.txt",
    "MinGW-w64 winpthreads": "https://raw.githubusercontent.com/mingw-w64/mingw-w64/v14.0.0/mingw-w64-libraries/winpthreads/COPYING",
    "GCC Runtime Library Exception 3.1": "https://raw.githubusercontent.com/gcc-mirror/gcc/releases/gcc-14.2.0/COPYING.RUNTIME",
    "GNU GPL v3 for the GCC runtime with the exception above": "https://raw.githubusercontent.com/gcc-mirror/gcc/releases/gcc-14.2.0/COPYING3",
    "Rust standard library MIT": "https://raw.githubusercontent.com/rust-lang/rust/1.100.1/LICENSE-MIT",
    "Rust standard library LLVM exception": "https://raw.githubusercontent.com/rust-lang/rust/1.100.1/LICENSES/LLVM-exception.txt",
    "Rust standard library Unicode": "https://raw.githubusercontent.com/rust-lang/rust/1.100.1/LICENSES/Unicode-3.0.txt",
    "Rust standard library BSD": "https://raw.githubusercontent.com/rust-lang/rust/1.100.1/LICENSES/BSD-2-Clause.txt",
    "ANGLE registry extensions": "https://raw.githubusercontent.com/google/angle/a0ccea1e8d1f2b7620db08c7cbbac7d01cfc38d6/LICENSE",
}
# Windows standard library dependencies from the pinned release compiler
# and the local GNU test compiler. Exclude tools and other target platforms.
STD_LIBS = {"addr2line", "adler2", "cfg-if", "foldhash", "gimli", "hashbrown",
            "libc", "memchr", "miniz_oxide", "object", "rustc-demangle"}
RUST_LOCKS = {
    "1.100.1": "45e36114b9fbeb1a778c470ea4e3a6e31b9ac2029de0d9a7077abac757ec0b29",
    "1.101.0": "e3007071f73ee4fddcf817e4a19c1ecea766b590c9a5469980341aa79473914e",
}
# All other dependencies must provide their own root license files. The
# following upstream crates omit those files but declare a standard choice.
STANDARD_TERMS = {
    **dict.fromkeys(APPLE_MIT, "MIT"),
    "backhand": "Apache-2.0", "clipboard-win": "BSL-1.0", "ecolor": "Apache-2.0",
    "eframe": "Apache-2.0", "egui": "Apache-2.0", "egui-winit": "Apache-2.0",
    "egui_glow": "Apache-2.0", "emath": "Apache-2.0", "epaint": "Apache-2.0",
    "epaint_default_fonts": "Apache-2.0", "gl_generator": "Apache-2.0",
    "khronos_api": "Apache-2.0", "profiling": "Apache-2.0",
    "winapi-x86_64-pc-windows-gnu": "Apache-2.0",
}
INCLUDED = {
    "epaint_default_fonts": ("fonts/Hack-Regular.txt", "fonts/OFL.txt",
                             "fonts/UFL.txt", "fonts/emoji-icon-font-mit-license.txt"),
    "liblzma-sys": ("xz/COPYING.0BSD",),
    "openssl-src": ("openssl/LICENSE.txt",),
    "regex-syntax": ("src/unicode_tables/LICENSE-UNICODE",),
    "tracing-core": ("src/spin/LICENSE",),
}
REVIEWED_TERMS = {
    "Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT", "Apache-2.0/MIT",
    "MIT OR GPL-3.0-only", "MIT / Apache-2.0", "BSD-2-Clause OR MIT OR Apache-2.0",
    "MIT", "MIT OR Apache-2.0", "Apache-2.0", "Apache-2.0 OR MIT", "MIT/Apache-2.0",
    "Apache-2.0 / MIT", "Unicode-3.0", "Unlicense OR MIT", "Unlicense/MIT",
    "BSL-1.0", "ISC", "0BSD OR MIT OR Apache-2.0", "BSD-3-Clause OR Apache-2.0",
    "BSD-2-Clause OR Apache-2.0 OR MIT", "MIT OR Apache-2.0 OR Zlib",
    "Zlib OR Apache-2.0 OR MIT", "MIT OR Zlib OR Apache-2.0",
}
SPECIAL_TERMS = {
    "dpi": "Apache-2.0 AND MIT",
    "epaint_default_fonts": "(MIT OR Apache-2.0) AND OFL-1.1 AND Ubuntu-font-1.0",
    "serialport": "MPL-2.0",
    "unicode-ident": "(MIT OR Apache-2.0) AND Unicode-3.0",
}
CONVENTIONAL = re.compile(r"^(?:unlicense|licen[cs]e|notice|copying|copyright|authors)", re.I)


def clean(text):
    return "\n".join(line.rstrip() for line in text.splitlines()).strip()


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def source(name, version):
    return f"https://static.crates.io/crates/{name}/{name}-{version}.crate"


def cargo(*args):
    command = ["cargo", *args, "--locked", "--offline", "--features", "vendored-openssl"]
    return subprocess.check_output(command, cwd=INSTALLER, encoding="utf-8")


def packages():
    return sorted({item for target in TARGETS for item in packages_for(target)})


def packages_for(target):
    lock = tomllib.loads((INSTALLER / "Cargo.lock").read_text(encoding="utf-8"))
    checksums = {(p["name"], p["version"]): p["checksum"] for p in lock["package"]
                 if p.get("source") == "registry+https://github.com/rust-lang/crates.io-index"}
    metadata = json.loads(cargo("metadata", "--filter-platform", target, "--format-version", "1"))
    tree = cargo("tree", "--target", target, "--edges", "normal,build",
                 "--prefix", "none", "--format", "{p}")
    selected = {tuple(line.split()[:2]) for line in tree.splitlines()}
    result = []
    for package in metadata["packages"]:
        name, version = package["name"], package["version"]
        key = name, "v" + version
        if key not in selected:
            continue
        selected.remove(key)
        if package["id"] == metadata["resolve"]["root"]:
            continue
        require(package["source"] == "registry+https://github.com/rust-lang/crates.io-index",
                f"Review source for {name} {version}")
        terms = package["license"]
        reviewed = terms == SPECIAL_TERMS[name] if name in SPECIAL_TERMS else terms in REVIEWED_TERMS
        require(reviewed, f"Review license for {name} {version}: {terms}")
        digest = checksums[name, version]
        require(re.fullmatch(r"[a-f0-9]{64}", digest), f"Invalid checksum for {name} {version}")
        result.append((name, version, digest, terms, Path(package["manifest_path"]).parent))
    require(not selected, f"Unresolved Cargo nodes: {selected}")
    expected = {"serialport", "epaint_default_fonts", "openssl-src", "liblzma-sys"}
    require(expected <= {item[0] for item in result}, "Review component notes for the new dependency graph")
    return sorted(result)


def add(notices, text, label):
    text = clean(text)
    require(text, f"Empty license file for {label}")
    notices[text].append(label)


def render(notices):
    return "\n\n".join("-----\n" + "\n".join(labels) + "\n\n" + text
                         for text, labels in notices.items())


def fetch(url, digest=None):
    with urlopen(url, timeout=30) as stream:
        data = stream.read()
    require(digest is None or sha(data) == digest, f"Unexpected upstream digest for {url}")
    return data


def runtime():
    notices = collections.defaultdict(list)
    for name, url in BASE_URLS.items():
        add(notices, fetch(url).decode("utf-8"), f"{name}\n{url}")
    rust_packages = {}
    links = []
    for version, digest in RUST_LOCKS.items():
        url = f"https://raw.githubusercontent.com/rust-lang/rust/{version}/library/Cargo.lock"
        links.append(url)
        for package in tomllib.loads(fetch(url, digest).decode("utf-8"))["package"]:
            if package["name"] in STD_LIBS:
                rust_packages[(package["name"], package["version"])] = package["checksum"]
    require({n for n, _ in rust_packages} == STD_LIBS, "Review Rust runtime packages")
    for (name, version), digest in sorted(rust_packages.items()):
        url = source(name, version)
        # Read only root license texts directly from the verified archive.
        with tarfile.open(fileobj=io.BytesIO(fetch(url, digest)), mode="r:gz") as archive:
            files = [m for m in archive if m.isfile() and m.name.count("/") == 1
                     and CONVENTIONAL.match(m.name.split("/")[1])]
            require(files, f"No notices in Rust standard library dependency {name}")
            for item in sorted(files, key=lambda member: member.name):
                add(notices, archive.extractfile(item).read().decode("utf-8"), f"{item.name}\n{url}")
    return RUNTIME_HEADER + "\n\nRust standard library source manifests\n" + "\n".join(links) + "\n\n" + render(notices) + "\n"


def generate(supplement):
    index = []
    texts = collections.defaultdict(list)
    sources = ["name\tversion\tsha256"]
    for name, version, digest, terms, root in packages():
        sources.append(f"{name}\t{version}\t{digest}")
        identity = f"{name} {version}"
        index.append(f"{identity}   [{terms}]\n  {source(name, version)}")
        licenses = sorted(p.name for p in root.iterdir() if p.is_file() and CONVENTIONAL.match(p.name))
        if not licenses:
            choice = STANDARD_TERMS.get(name)
            require(choice and choice in terms, f"Review missing license text for {identity}")
            if name in APPLE_MIT:
                add(texts, (INSTALLER / "licenses/objc2-MIT.txt").read_text(encoding="utf-8"), identity)
            index[-1] += f"\n  Standard terms for crate code: {choice} (full text below)"
        for file in [*licenses, *INCLUDED.get(name, ())]:
            add(texts, (root / file).read_text(encoding="utf-8"), f"{identity} / {file}")
        if name == "khronos_api":
            egl = (root / "api_egl/api/egl.xml").read_text(encoding="utf-8")
            add(texts, egl.split("<!--", 1)[1].split("-->", 1)[0], f"{identity} / EGL registry")
            for file in ["gl.xml", "wgl.xml"]:
                data = (root / "api/xml" / file).read_text(encoding="utf-8")
                add(texts, data.split("<comment>", 1)[1].split("-----", 1)[0], f"{identity} / {file}")
        if name == "serialport":
            serial = f"{identity}\n{source(name, version)}"
        if name == "openssl-src":
            openssl = version.split("+", 1)[1]
        if name == "liblzma-sys":
            header = (root / "xz/src/liblzma/api/lzma/version.h").read_text(encoding="utf-8")
            xz = ".".join(re.findall(r"#define LZMA_VERSION_(?:MAJOR|MINOR|PATCH) (\d+)", header))
            require(len(xz.split(".")) == 3, "Review liblzma version")
    intro = f"""SolioBridge desktop installer
Third-party notices for Windows, Linux and macOS

These notices cover the desktop application and its build dependencies.
Firmware, radio packages and voice assets have separate notices.
The dependency list includes build tools for completeness. The licenses of
individual components continue to apply to those components.

Source for the unmodified Mozilla Public License 2.0 component
{serial}
The link downloads the exact crate source as a gzip-compressed tar archive.
The full MPL 2.0 is included below. Your rights under that license remain
unchanged.

Native libraries
OpenSSL {openssl} from openssl-src (vendored build). Apache License 2.0.
Copyright The OpenSSL Project Authors. https://openssl-library.org/
liblzma {xz} from XZ Utils. Copyright (C) The XZ Utils authors and
contributors. The linked library uses the BSD Zero Clause License.
https://tukaani.org/xz/

Fonts embedded by epaint_default_fonts
Hack Regular, Source Foundry Authors and Bitstream Inc.
Noto Emoji Regular, Copyright 2013 Google Inc. All Rights Reserved.
Noto is a trademark of Google Inc.
Ubuntu Light, Copyright 2011 Canonical Ltd. Ubuntu and Canonical are
registered trademarks of Canonical Ltd.
Emoji icon font, Copyright (c) 2014 John Slegers.
Their respective license texts are included below.

Rust and platform runtime
Rust standard library, Apache-2.0 OR MIT, subject to individual exceptions.
Copyright The Rust Project Developers (https://thanks.rust-lang.org).
Core Unicode data, Copyright 1991-2024 Unicode, Inc.
Compiler builtins, Copyright 2003-2019 University of Illinois at
Urbana-Champaign. Backtrace, Copyright 2014 Alex Crichton.
MPMC, Copyright 2019 The Crossbeam Project Developers.
See the Rust distribution's share/doc/rust/COPYRIGHT-library.html.
MinGW-w64 runtime and winpthreads notices are included below, as are the
GCC Runtime Library Exception 3.1 and the accompanying GPL version 3.

=== Cargo dependency inventory ({len(index)} packages) ===

"""
    notices = intro + "\n".join(index) + "\n\n=== Package notices ===\n\n" + render(texts) + "\n\n" + supplement
    return {OUT: notices, SOURCES: "\n".join(sources) + "\n"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail if checked-in output differs")
    parser.add_argument("--refresh-runtime", action="store_true", help="download upstream runtime notices")
    args = parser.parse_args()
    current = OUT.read_text(encoding="utf-8") if OUT.exists() else ""
    if args.refresh_runtime:
        supplement = runtime()
    else:
        _, separator, body = current.partition(RUNTIME_HEADER)
        supplement = separator + body
    digest = sha(supplement.encode("utf-8"))
    require(digest == RUNTIME_SHA256, f"Review runtime notice supplement. SHA-256 {digest}")
    for filename, result in generate(supplement).items():
        current = filename.read_text(encoding="utf-8") if filename.exists() else ""
        if args.check:
            require(result == current, f"Regenerate {filename.name} using {Path(__file__).name}")
        elif result != current:
            filename.parent.mkdir(exist_ok=True)
            filename.write_text(result, encoding="utf-8", newline="\n")
        print(f"{filename.name} verified. SHA-256 {sha(result.encode('utf-8'))}")


if __name__ == "__main__":
    main()

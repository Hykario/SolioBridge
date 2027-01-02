"""Collect notices for potential browser dependencies of the two pinned Zigbee2MQTT UIs."""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile
import tempfile
import time
from urllib.request import urlopen

import yaml

if __package__:
    from .inventory import HERE, SOURCE_REVISIONS, as_tsv, ensure
else:
    from inventory import HERE, SOURCE_REVISIONS, as_tsv, ensure

CLASSIC = "zigbee2mqtt-frontend"
WIND = "zigbee2mqtt-windfront"
LOCKS = {
    CLASSIC: ("nurikk", "0.9.21", "pnpm-lock.yaml",
              "6611f225ef24758d586d8652cdae6e8a484d31bac2b9404e449362eadcc6a1d9"),
    WIND: ("Nerivec", "2.16.0", "package-lock.json",
           "951a2f19f4d110d2efe2cc89da7ff5c0a6b11e4758f8d526e8d663e86f070c17"),
}
# The two projects list runtime packages, tests and tooling together under
# devDependencies. Include candidate browser code, styles and polyfills.
ROOTS = {
    CLASSIC: """
        @codemirror/lang-javascript @ebay/nice-modal-react @fortawesome/fontawesome-free
        @rjsf/bootstrap-5 @rjsf/core @uiw/codemirror-theme-github @uiw/react-codemirror
        bootstrap classnames color-convert d3-drag d3-force d3-force-reuse d3-selection
        d3-zoom deep-diff deep-object-diff events file-saver i18next
        i18next-browser-languagedetector jszip lodash notyf react react-app-polyfill
        react-bootstrap react-css-theme-switcher react-dom react-i18next react-image
        react-notifications-component react-router-dom react-table react-transition-group
        reconnecting-websocket store2 timeago.js unistore ws
    """,
    WIND: """
        @ebay/nice-modal-react @floating-ui/react @fortawesome/fontawesome-svg-core
        @fortawesome/free-solid-svg-icons @fortawesome/react-fontawesome @tanstack/react-table
        @virtuoso.dev/masonry daisyui fflate file-saver i18next i18next-browser-languagedetector
        lodash react react-app-polyfill react-dom react-i18next react-image react-router
        react-select react-virtuoso reagraph store2 tailwindcss timeago.js ws zustand
    """,
}


def fetch(url, pin, cache):
    algorithm, encoded = pin.split("-", 1)
    expected = base64.b64decode(encoded, validate=True).hex()
    path = cache / expected if cache else None
    if path and path.is_file():
        payload = path.read_bytes()
    else:
        for attempt in range(3):
            try:
                with urlopen(url, timeout=30) as response:
                    payload = response.read(64 * 1024 * 1024)
                break
            except OSError:
                if attempt == 2:
                    raise
                time.sleep(2**attempt)
    ensure(hashlib.new(algorithm, payload).hexdigest() == expected, f"Bad digest for {url}")
    if path and not path.exists():
        # Several packages may request the same supplemental license at once.
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            local = Path(tmp) / expected
            local.write_bytes(payload)
            local.replace(path)
    return payload


def pin256(digest):
    return "sha256-" + base64.b64encode(bytes.fromhex(digest)).decode("ascii")


def load_lock(name, cache):
    owner, version, path, digest = LOCKS[name]
    commit = SOURCE_REVISIONS[name, version]
    url = f"https://raw.githubusercontent.com/{owner}/{name}/{commit}/{path}"
    return fetch(url, pin256(digest), cache)


def pnpm_packages(raw):
    lock = yaml.safe_load(raw)
    roots = lock["importers"]["."]["devDependencies"]
    queue = [(name, roots[name]["version"]) for name in ROOTS[CLASSIC].split()]
    seen = set()
    while queue:
        name, version = queue.pop()
        key = f"{name}@{version}"
        if key in seen or name.startswith("@types/"):
            continue
        seen.add(key)
        info = lock["snapshots"][key]
        queue.extend(info.get("dependencies", {}).items())
        version = version.split("(", 1)[0]
        meta = lock["packages"][f"{name}@{version}"]
        resolution = meta["resolution"]
        if name == "@rjsf/bootstrap-5":
            # The upstream lock points to a mutable branch and lacks integrity.
            # The source bundler compares this package with the fork's Git tree.
            url = resolution["tarball"]
            ensure(url == "https://raw.githubusercontent.com/nurikk/fileshare/refs/heads/main/"
                   "rjsf-bootstrap-5-4.2.0.tgz", "Review the custom bootstrap tarball")
            url = url.replace("refs/heads/main", "24cc560af13696739235a902c6846361243e42f9")
            version = meta["version"]
            digest = pin256("e76a507c79f43c80140b840ecff6bf0a6ced8521f05c2c47bcb84d9aaf63d965")
        else:
            url = f"https://registry.npmjs.org/{name}/-/{name.split('/')[-1]}-{version}.tgz"
            digest = resolution["integrity"]
        yield name, version, url, digest


def npm_packages(raw):
    lock = json.loads(raw)["packages"]
    queue = [f"node_modules/{name}" for name in ROOTS[WIND].split()]
    seen = set()
    while queue:
        path = queue.pop()
        name = path.split("node_modules/")[-1]
        if path in seen or name.startswith("@types/"):
            continue
        seen.add(path)
        meta = lock[path]
        for dep in set(meta.get("dependencies", {})) | set(meta.get("peerDependencies", {})):
            parent = path + "/"
            while parent + "node_modules/" + dep not in lock and parent:
                parent = parent.rsplit("node_modules/", 1)[0]
            key = parent + "node_modules/" + dep
            if key in lock or dep in meta.get("dependencies", {}):
                queue.append(key)
        yield name, meta["version"], meta["resolved"], meta["integrity"]


def candidates(cache):
    packages = {}
    for frontend, parse in [(CLASSIC, pnpm_packages), (WIND, npm_packages)]:
        for package in parse(load_lock(frontend, cache)):
            packages.setdefault(package, set()).add(frontend)
    return packages


def notices_for(package, cache):
    name, version, url, pin = package
    raw = fetch(url, pin, cache)
    files = {}
    manifest = None
    with tarfile.open(fileobj=io.BytesIO(raw)) as archive:
        for member in archive:
            if not member.isfile() or "/" not in member.name:
                continue
            filename = member.name.split("/", 1)[1]
            if filename == "package.json":
                manifest = json.loads(archive.extractfile(member).read())
            elif re.fullmatch(r"(LICENSE(-MIT)?|COPYING|NOTICE|CopyrightNotice)(\.(md|markdown|txt))?",
                              filename.split("/")[-1], re.I):
                files[filename] = archive.extractfile(member).read()
            elif name == "isarray" and filename == "README.md":
                files[filename] = archive.extractfile(member).read().split(b"## License\n", 1)[1]
            elif name == "pako" and filename == "lib/zlib/deflate.js":
                source = archive.extractfile(member).read()
                files[filename] = source[source.index(b"// (C)"):].split(b"\n\n", 1)[0]
    ensure(manifest and manifest["name"].lower() == name.lower()
           and manifest["version"] == version, f"Bad manifest for {name} {version}")

    license_id = manifest.get("license")
    if not license_id and manifest.get("licenses"):
        ensure({item["type"] for item in manifest["licenses"]} == {"MIT"}, "Review licenses")
        license_id = "MIT"
    if name == "webgl-constants":
        ensure(files["LICENSE"].startswith(b"MIT License"), "Review webgl-constants")
        license_id = "MIT"
    ensure(license_id, f"Review license for {name} {version}")
    if not files:
        key = "@uiw" if name.startswith("@uiw/") else name
        ensure(key in EXTERNAL or name in MIT_ATTRIBUTIONS, f"No notice for {name} {version}")
        if key in EXTERNAL:
            files.update(external(key, cache))
        if name in MIT_ATTRIBUTIONS:
            ensure(license_id == "MIT", f"Check terms for {name}")
            standard = next(iter(external("MIT", cache).values()))
            grant = standard[standard.index(b"Permission is hereby granted"):]
            files["MIT terms and project attribution"] = MIT_ATTRIBUTIONS[name].encode() + b"\n\n" + grant
    if name == "react-icons":
        for icon in ("Bootstrap Icons", "Ionicons", "Grommet Icons", "Ant Design Icons"):
            files.update(external(icon, cache))
    return license_id, files


# Some tarballs contain no standalone license. Use upstream text, or the
# declared MIT terms with author/project information where no text was found.
MIT_ATTRIBUTIONS = {
    "unistore": "© Jason Miller",
    "json-schema-merge-allof": "© Martin Hansen",
    "html-parse-stringify": "Author Henrik Joreteg",
    "hold-event": "Author Yomotsu",
    "stats-gl": "Author Renaud ROHLINGER",
    "@rjsf/bootstrap-5": "react-jsonschema-form contributors. Bootstrap 5 port by nurikk, 2022-06-19."
                         "\nhttps://github.com/nurikk/react-jsonschema-form/commit/706eb18f052447353ebeb6781b2c0f5a67a8fa08"
                         "\nThe package declares MIT. The repository carries the Apache 2.0 license."
                         "\nBoth notices are included. Compared with Bootstrap 4 v4.2.0 the mapped"
                         "\nsources change WrapIfAdditional.tsx, CheckboxesWidget.tsx and SelectWidget.tsx.",
}
EXTERNAL = {
    "MIT": ("spdx/license-list-data/v3.25.0/text/MIT.txt",
            "b85dcd3e453d05982552c52b5fc9e0bdd6d23c6f8e844b984a88af32570b0cc0"),
    "@uiw": ("uiwjs/react-codemirror/8b091c37ff52077bf63bf97302a90b45f57c8646/LICENSE",
             "fd1f049b3bb5cbaf5143516b72dbc6805cd30cca0cda94edb37160e37662fd17"),
    "@react-aria/ssr": ("adobe/react-spectrum/461b604744dba2ed8cc4b0a90effb4d1c24fca4a/LICENSE",
                        "7dfe6526888bac51759c99f9a51262ba2711a8c12a067f2181609dd9a4066b84"),
    "store2": ("nbubna/store/bb2680d482236f7fcae06f416a2d9921b733246d/LICENSE-MIT",
               "86ba5809b96a10a509a6d2ca5d5bed2ab3d5cb2048c519fd233ffc13733745b9"),
    "draco3d": ("google/draco/1.5.9/LICENSE",
                "d3709b0fb4b8a94bbb1d02b8a2e484f258b0d9c5c5a01f940391f3fe662cd1a4"),
    "@mediapipe/tasks-vision": ("google-ai-edge/mediapipe/ce3cd94f457970502adb855fc723d2d13ae47980/LICENSE",
                                "8707eef0533987efc5b155d64761eeb6e20793f50b9bd1a68dad1cf4719d0ed8"),
    "@rjsf/bootstrap-5": ("nurikk/react-jsonschema-form/706eb18f052447353ebeb6781b2c0f5a67a8fa08/LICENSE.md",
                          "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4"),
    "@react-three/fiber": ("pmndrs/react-three-fiber/v9.8.2/LICENSE",
                           "9c35b5de7b7493a707fffe4eb23bd2f7f449153c1911f7c6eefb4e591fd5349a"),
    "maath": ("pmndrs/maath/a03a7a41941ca4423d504bb1898e2f2a3593b1b4/LICENSE",
              "f8ed15d0893b846b869dc0290a5aee14c82319a09d3522091ad300a0e5f73291"),
    # @rjsf/bootstrap-5's source map imports these icon sets from react-icons.
    "Bootstrap Icons": ("twbs/icons/v1.11.1/LICENSE",
                        "0623348b57e817b6897c41b6065380b599d5befe2839d83270566c605e430441"),
    "Ionicons": ("ionic-team/ionicons/v4.6.4-1/LICENSE",
                 "c89dabc60b2e4e1a04b33bd7010b5a56bb4725ffe8c00d793a5ae009fbbfebd8"),
    "Grommet Icons": ("grommet/grommet-icons/1874665612ee2a000fdd05105a5421cf12d05f7a/LICENSE",
                      "8ced93374d517d3f67dd5bf038c7b310367fae8124f480c688126bfdb02ec40b"),
    "Ant Design Icons": ("ant-design/ant-design-icons/6db0ecb4995c1577dbac8718bb9c3dd6824a260b/LICENSE",
                         "5d367fb0a07340571542eb4ee8eb1add62d37b71bad6786a57c2e9a86bf76c70"),
}


def external(key, cache):
    path, digest = EXTERNAL[key]
    url = f"https://raw.githubusercontent.com/{path}"
    return {f"{key} | {url}": fetch(url, pin256(digest), cache)}


def collect(cache):
    packages = candidates(cache)
    rows, notices = [], {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = pool.map(lambda pkg: notices_for(pkg, cache), packages)
        for (package, users), (license_id, files) in zip(packages.items(), results, strict=True):
            name, version, url, pin = package
            for filename, body in files.items():
                text = body.decode("utf-8").strip()
                ensure(text, f"Empty notice for {name} {version}")
                notices.setdefault(text, set()).add(f"{name} {version} | {filename}")
            rows.append((name, version, license_id, ", ".join(sorted(users)), url, pin))
    output = [
        "SolioBridge public firmware — supplemental Zigbee2MQTT browser notices",
        "Candidate dependencies of zigbee2mqtt-frontend 0.9.21 and zigbee2mqtt-windfront 2.16.0.",
        "The list includes possible dependencies even when a build may have omitted them.",
        "See licensing/base/frontend.tsv for package URLs and digests, and NOTICES.txt for",
        "directly installed packages, fonts and other notices. Identical texts appear once.",
        "Where no license file was supplied, the declared MIT terms and project attribution",
        "are provided or a separate upstream license document is identified by its URL.",
        "JSZip is used under the MIT option. The original file includes both options.",
        "See the custom @rjsf/bootstrap-5 entry for its MIT and Apache notices.",
        "",
    ]
    for names, text in sorted((sorted(names), text) for text, names in notices.items()):
        output.extend(["=" * 72, *names, "", text, ""])
    return {
        "frontend.tsv": as_tsv(("package", "version", "license", "frontend", "url", "integrity"), rows),
        "FRONTEND-NOTICES.txt": "\n".join(line.rstrip() for line in "\n".join(output).splitlines()) + "\n",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="replace generated inventories")
    parser.add_argument("--cache", type=Path, help="optional directory for public inputs")
    args = parser.parse_args()
    if args.cache:
        args.cache.mkdir(parents=True, exist_ok=True)
    for name, content in collect(args.cache).items():
        target = HERE / name
        if args.write:
            target.write_text(content, encoding="utf-8", newline="\n")
        else:
            ensure(content == target.read_text(encoding="utf-8"), f"Out of date: {name}")
        print(f"{name} | {len(content.splitlines())} lines")


if __name__ == "__main__":
    main()

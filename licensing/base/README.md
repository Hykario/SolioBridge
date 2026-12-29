# Public firmware notices

These inventories cover the pinned [public SquashFS](../../firmware/root.squashfs).
They exclude SONOFF images, private backups, and device-specific files. Keep
the notices and inventories with the binary release. See the [source archive
builder](../sources.py) for the separate source distribution.

| File | Evidence |
| --- | --- |
| [alpine.tsv](alpine.tsv) | 16 minirootfs package records and 53 packages identified by comparing regular files against pinned APKs. A dash indicates a minirootfs record. All 81 regular files other than the two local account files, `etc/passwd` and `etc/group`, match the pinned minirootfs. |
| [npm.tsv](npm.tsv) | 114 installed package locations checked against [package-lock.json](../../linux/package-lock.json), including nested versions. The 359 shipped files of the four GPL packages match the locked npm distributions. The image omits some type declarations and source maps. |
| [NOTICES.txt](NOTICES.txt) | Installed JavaScript package licenses and notices, Inter, and selected frontend licenses including Noto Sans and Font Awesome. The MIT grant for glossy 0.1.7 comes from its embedded LICENSE. |
| [frontend.tsv](frontend.tsv) | 332 potential browser dependencies resolved from the upstream lockfiles, including their download URLs and integrity digests. |
| [FRONTEND-NOTICES.txt](FRONTEND-NOTICES.txt) | Supplemental license notices for those dependencies. Identical texts appear once. |

The portable image omits the main e2fsprogs package but includes e2fsprogs-libs
and libcom_err. Both ARM64 serialport bindings, for musl and glibc, remain
under `@serialport/bindings-cpp` with that package's license, sources and
`binding.gyp`.

## Verify or regenerate

Use Linux with Python 3.11 or newer, PyYAML, `unsquashfs` and network access.
Run from the repository root. Supply the public APK downloads named in
[apks.json](../../linux/apks.json) and
[hardware-apks.json](../../linux/hardware-apks.json) and the [pinned Alpine minirootfs](../../linux/lab.py) as `root.tar.gz` in `dev/work/linux`
or choose another directory with `inventory.py --cache PATH`.

```sh
python3 -B licensing/base/inventory.py
python3 -B licensing/base/frontends.py --cache dev/work/licensing/browser
```

By default both commands check the generated files. Append `--write` to a
command to regenerate its files after reviewing changes to the pinned inputs.
The browser cache is optional. The scripts verify input digests before reading
package archives. They never install or run the downloaded packages.

## Release checks

- Confirm the four GPL Zigbee package sources in [zigbee.tsv](../zigbee.tsv)
  and the Alpine recipes, inputs and patches reproduce the shipped programs.
  The npm provenance statements for Zigbee2MQTT, WindFront and zigbee-on-host
  match the npm archive digests and Git revisions. The classic frontend
  0.9.21 lacks that attestation. Its locked npm archive matches the
  [tagged source](https://github.com/nurikk/zigbee2mqtt-frontend/tree/4a21fb2780a3a26847ee96a98c49dc3f793c2998)
  byte for byte for `LICENSE`, `README.md` and `index.js`. The two manifests
  agree on package dependencies and the build command. Their package manager
  settings and publication hooks differ. These comparisons do not verify
  signatures or demonstrate a byte-identical rebuild.
- Both browser projects classify runtime code as development dependencies.
  The explicit roots in [frontends.py](frontends.py) include plausible browser
  imports and their dependencies. Build tools, tests and type packages are
  generally excluded. Review generated bundles for omissions or vendored
  code on each update. The list may include unused modules.
- The classic frontend commits Bootstrap 5.3.2 themes separately from its
  locked Bootstrap dependency. Keep the theme notice in `NOTICES.txt`.
- Check external notices against upstream when updating. For packages without
  license files, [frontends.py](frontends.py) identifies supplementary upstream
  texts and the projects for which the declared MIT terms are combined with
  their published attribution.

## Bootstrap 5 form sources

The classic frontend lockfile references `@rjsf/bootstrap-5` 4.2.0 on a
mutable branch without an integrity digest. For a rebuild use the archived
`rjsf-bootstrap-5-4.2.0.tgz` from the [pinned upload](https://github.com/nurikk/fileshare/commit/24cc560af13696739235a902c6846361243e42f9).
The [source bundler](../sources.py) also includes the
[original port by nurikk](https://github.com/nurikk/react-jsonschema-form/commit/706eb18f052447353ebeb6781b2c0f5a67a8fa08)
under `react-jsonschema-form-706eb18f052447353ebeb6781b2c0f5a67a8fa08.tar.gz`.
It verifies both archive digests and compares the packaged README, manifest
and 29 TypeScript sources in each of the five source maps byte for byte with
`packages/bootstrap-5/` in that tree. This establishes the source of the
pinned dependency. The upstream lock alone cannot prove which tarball the
original frontend build downloaded.

Compared with [Bootstrap 4 v4.2.0](https://github.com/rjsf-team/react-jsonschema-form/tree/v4.2.0/packages/bootstrap-4),
the port changes `WrapIfAdditional.tsx`, `CheckboxesWidget.tsx` and
`SelectWidget.tsx`. All three match the port's Git tree. Its
[package manifest](https://github.com/nurikk/react-jsonschema-form/blob/706eb18f052447353ebeb6781b2c0f5a67a8fa08/packages/bootstrap-5/package.json)
declares MIT, while its [repository license](https://github.com/nurikk/react-jsonschema-form/blob/706eb18f052447353ebeb6781b2c0f5a67a8fa08/LICENSE.md)
is Apache 2.0. Retain both notices and the port attribution in
[FRONTEND-NOTICES.txt](FRONTEND-NOTICES.txt).

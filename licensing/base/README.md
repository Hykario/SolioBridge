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
  relies on its release tag. These comparisons do not verify signatures
  or demonstrate a byte-identical rebuild.
- Both browser projects classify runtime code as development dependencies.
  The explicit roots in [frontends.py](frontends.py) include plausible browser
  imports and their dependencies. Build tools, tests and type packages are
  generally excluded. Review generated bundles for omissions or vendored
  code on each update. The list may include unused modules.
- The classic frontend commits Bootstrap 5.3.2 themes separately from its
  locked Bootstrap dependency. The custom `@rjsf/bootstrap-5` 4.2.0 tarball
  has no digest in the upstream lock. The [pinned copy](https://github.com/nurikk/fileshare/commit/24cc560af13696739235a902c6846361243e42f9)
  includes source text in its source maps. Its manifest declares MIT and
  its README points to Apache 2.0. The [upstream Bootstrap 4 package](https://github.com/rjsf-team/react-jsonschema-form/tree/v4.2.0/packages/bootstrap-4)
  has the same combination. Of the 29 source files in the custom package's
  development source map, 26 match upstream byte for byte. `WrapIfAdditional.tsx`,
  `CheckboxesWidget.tsx` and `SelectWidget.tsx` differ. Both license texts
  and the pinned custom package are included. The upstream project license
  alone cannot establish the contributor rights for these three changes.
- Check external notices against upstream when updating. For packages without
  license files, [frontends.py](frontends.py) identifies supplementary upstream
  texts and the projects for which the declared MIT terms are combined with
  their published attribution.

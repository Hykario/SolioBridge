# SolioBridge licensing and source code

[GPL-3.0-only](../LICENSE) covers SolioBridge’s original code, build scripts and original documentation. Keep the [copyright and warranty notice](NOTICE.txt). If you distribute modified versions of the program, mark your changes and dates, keep the same GPL terms for that work and provide the corresponding source. Separate programs in the firmware, libraries, fonts and other third-party material retain their own licenses. The project grants no rights to third-party trademarks or SONOFF firmware.

Open **Licenses** on the installer’s first screen to read the notices offline. For a release, download the source tree from the **same tag** and `SolioBridge-Third-Party-Sources.tar` from the [release page](https://github.com/Hykario/SolioBridge/releases). Verify both the installer and source archive against `SHA256SUMS`. Keep the tagged source tree with the archive. It supplies SolioBridge’s build scripts, installation instructions and recovery procedure.

## What ships

| Component | Notices and source |
| --- | --- |
| Windows and Linux installers | [Notices, fonts and runtime exceptions](../installer/licenses/THIRD-PARTY-NOTICES.txt) and [locked crate digests](../installer/licenses/crates.tsv). The archive contains the unchanged `.crate` files in `crates/`, including serialport under MPL 2.0 and vendored OpenSSL via openssl-src. |
| Alpine 3.23 ARM64 userspace | [Package versions and origins](base/alpine.tsv), [upstream notices](alpine/NOTICES.txt) and [source pins](alpine/sources.tsv). Under `aports/` each revision archive contains the package’s APKBUILD, configuration and patches. Its external inputs are in the adjacent directory named for that origin. |
| Zigbee2MQTT and web interfaces | [Installed npm packages](base/npm.tsv), [licenses and fonts](base/NOTICES.txt), [possible browser dependencies](base/frontend.tsv) and [supplemental notices](base/FRONTEND-NOTICES.txt). The archive includes the [four pinned source trees](zigbee.tsv) with their build scripts and lockfiles, plus the [Bootstrap 5 form package and its source tree](base/README.md#bootstrap-5-form-sources). |
| Matter worker | [Bundled packages and license texts](matter/NOTICES.txt) and [locked npm inputs](../linux/matter/package-lock.json). The archive contains the npm tarballs with TypeScript sources under `matter/`, including both bundled versions of Noble curves and hashes. |
| Installer Wi-Fi and SSH programs, libraries and spoken prompts | [Notices](assets/NOTICES.txt), [provenance and build instructions](assets/README.md), and [dnsmasq source with Alpine patches](assets/dnsmasq-2.91-r1-source.tar). |
| Dashboard font | [Inter license and credits](../linux/Inter-LICENSE.txt). |

Use the [desktop build instructions](../firmware/README.md#run-or-package-the-installer), [Linux build instructions](../linux/README.md#optional-base-rebuild-from-source) and [asset builder](../docs/components.md#desktop-installer-assets). To rebuild an Alpine package, unpack its revision archive, copy the corresponding upstream inputs beside `APKBUILD` and use `abuild -r -s "$PWD"` there in an Alpine 3.23 aarch64 build environment with an ordinary build user and signing key. Keep the shared libraries replaceable under their respective terms. For the classic frontend the upstream archive excludes the source files. The bundler retrieves its pinned Git tree and includes the actual TypeScript source.

The installer obtains board-specific binaries from the owner’s own device. Keep the signed boot chain, kernel, device-specific drivers, credentials, backups and personalized disk images out of public releases. The installer does not grant redistribution rights for those files.

The [Matter build](../linux/sensors.md#build-and-verification) checks the packages used by the worker against the notices embedded in the installer. The worker also includes the Apache-2.0 and MIT texts. To refresh the notices after changing dependencies, copy the `.mjs` and `.json` files from `linux/matter/` into a clean temporary directory. There, run `npm ci --ignore-scripts` with Node.js 24 and `node build.mjs --notices > NOTICES.txt`. Review the changes, replace `licensing/matter/NOTICES.txt` and rebuild the worker and source archive.

## Preparing a release

1. Review the [base audit](base/README.md) when firmware or dependency inputs change. Use Python 3.11 or later and Git for the source bundler. Release builds use the locked vendored OpenSSL. Leave `OPENSSL_DIR` and `OPENSSL_NO_VENDOR` unset. MinGW needs GNU Make and a Unix-style Perl such as MSYS2 Perl with `IPC::Cmd`, `ExtUtils::MakeMaker` and `Pod::Usage`. The Windows packager checks these before compilation. It uses up to six Make jobs by default and respects an existing `MAKEFLAGS` setting.
2. From the repository root on Windows with PowerShell 7, Node.js 24 and npm, run the following commands. The last command builds and tests the installer while checking third-party sources. It stages both outputs and writes the two-entry checksum file after both checks pass. Use the same checkout path and keep `dev/work/rust/target/` between builds so Cargo can reuse compiled dependencies.

```sh
python -B linux/matter/build.py
cargo fetch --locked --manifest-path installer/Cargo.toml
python -B installer/tools/installer_notices.py --check
python -B licensing/sources.py --build-windows --dist dev/work/linux/distribution
```

   The first run needs network access. With the npm, Cargo and source caches populated, set `npm_config_offline=true`, omit `cargo fetch` and add `--offline` to the last command. For a separate checkout, point `--cache` at the original `dev/work/licensing/` directory to reuse the downloads. Every source is verified again. If the installer and its initial checksum are already built, omit `--build-windows`.

3. Add the [Linux build](../firmware/README.md#run-or-package-the-installer) and its `.sha256` file from the same commit to the distribution folder. Keep the two-entry Windows and sources checksum file intact. Transfer the verified worker at `dev/work/linux/matter/matter.mjs` alongside the distribution folder, preserving both paths. From the same reviewed, clean checkout on the offline signing host, run the [release packager](../ci/prepare_release.py) with the release tag and the path to the signing key outside the checkout.

```sh
python -B ci/prepare_release.py v1.2.0 PRIVATE_KEY.pem
```

4. Attach all seven files in `dev/work/linux/release/v1.2.0/` to a draft for that tag. Include the Windows EXE, Linux tarball, signed `SolioBridge-v1.2.0.sbu`, third-party sources, signed update archive and manifest, and final `SHA256SUMS`. Link the installation guide, license and corresponding source. Verify all six digests, the downloadable tagged sources and the archive contents before publishing.
5. Retain matching sources for every distributed binary, including the public base image and any mirrors. Provide source at no extra charge alongside online downloads. On physical media, include the matching sources on that media. See [GPLv2 section 3](texts/GPL-2.txt), [GPLv3 sections 5–6](../LICENSE), [MPL 2.0 section 3](texts/MPL-2.0.txt) and the component notices. An inventory or a list of external links alone does not supply the archive.

For a source-only rehearsal, omit `--dist`. This writes the archive under the ignored `dev/work/licensing/` directory. Add `--offline` to reuse verified cached files. The bundler uses explicit file lists and checksums. It refuses missing or altered inputs. Run `python -B licensing/sources.py --check` for the offline repository checks without downloading sources. To update the Alpine notices after reviewing new source pins, run `python -B licensing/alpine/notices.py` against the fetched inputs. Recheck the new output before publication.

## Review before publication

The pinned public base predates the current source build. A byte-identical rebuild of that older base or its prebuilt web bundles has not been demonstrated. The browser notice inventory intentionally includes possible dependencies. See the [base audit](base/README.md) for the source comparisons, fork attribution and limits of these checks.

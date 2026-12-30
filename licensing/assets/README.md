# Public installer assets

Ship [NOTICES.txt](NOTICES.txt), the [GPLv2](../texts/GPL-2.txt) and
[GPLv3](../../LICENSE) texts and the [dnsmasq source archive](dnsmasq-2.91-r1-source.tar)
with every distribution of [public.tar.gz](../../installer/assets/public.tar.gz),
including the standalone installer. For downloads, make the source available
alongside the binaries at no additional charge. Keep the matching versions
available together. See GPLv2 section 3 and GPLv3 section 6.

## Contents and provenance

- **dnsmasq 2.91-r1** comes unchanged from the [Alpine v3.23 aarch64 package](https://pkgs.alpinelinux.org/package/v3.23/main/aarch64/dnsmasq).
  Its `src/dnsmasq.c` specifies GPL version 2 or 3. Preserve those choices
  despite the broader `GPL-2.0-or-later` label in Alpine's package metadata.
  The source archive includes the [upstream tarball](https://www.thekelleys.org.uk/dnsmasq/dnsmasq-2.91.tar.xz)
  plus the complete [Alpine package directory](https://github.com/alpinelinux/aports/tree/dd670a296c3f2dd13c9ea43590ede4845aa7dad6/main/dnsmasq)
  at the commit in the APK metadata, including the build recipe, nine
  patches and install scripts.
- **hostapd and hostapd_cli 2.11-r4** come unchanged from the [Alpine v3.23 aarch64 package](https://pkgs.alpinelinux.org/package/v3.23/main/aarch64/hostapd).
  The [Alpine recipe](https://github.com/alpinelinux/aports/tree/f6e4cdf0245ddfb478e2b58905a7c5ab8bb34838/main/hostapd)
  uses [hostapd 2.11](https://w1.fi/releases/hostapd-2.11.tar.gz).
  Preserve the BSD-3-Clause notice and the additional notices for the
  included code. Do not imply endorsement.
- **Dropbear 2026.95-r0**, including `dropbearkey`, comes from the
  [Alpine v3.24 ARM64 package](https://pkgs.alpinelinux.org/package/v3.24/main/aarch64/dropbear)
  with `utmps-libs` 0.1.3.3-r0 and `skalibs-libs` 2.15.0.0-r0 from the same branch.
  The builder stores the unchanged libraries under their runtime sonames.
  The [upstream release](https://github.com/mkj/dropbear/blob/DROPBEAR_2026.95/CHANGES)
  includes security fixes newer than the v3.23 package. The base system stays on Alpine 3.23.
  Keep the Dropbear and ISC notices in [NOTICES.txt](NOTICES.txt).
- **Voice prompts** use 21 [Heart recordings](../../linux/voice) generated with
  [Kokoro-82M v1.0](https://huggingface.co/hexgrad/Kokoro-82M). The archive
  includes only PCM audio. The [model and voice files](../../docs/components.md#voice-recordings)
  and ONNX Runtime stay on the recording host.

The `stock` entries in [radio-pack.json](../../linux/radio-pack.json) are
checksums for local extraction from the owner's bridge. Redistribution
rights for those AIC8800D80 files have not been established. Keep the 15
firmware and configuration files, three kernel modules, device keys, private
backups and personalized images out of public packages.

## Verification

Run the offline check from the repository root with Python 3. The second
command additionally compares the shipped executables and build commits
against the five [pinned Alpine APKs](../../linux/radio-pack.json)
when cached locally.

```sh
python3 -B licensing/assets/verify.py
python3 -B licensing/assets/verify.py --apks dev/work/linux
```

To regenerate the executables and prompts from pinned packages and checked-in audio in a
temporary directory, run `python3 -B installer/assets/build.py --check` as a
regular user on Ubuntu 24.04 x86-64 with Python 3.12+. This checks the
uncompressed archive contents. It does not compile dnsmasq.

To build dnsmasq from the source archive, use an Alpine v3.23 aarch64
[abuild](https://gitlab.alpinelinux.org/alpine/abuild) environment as a
regular user with a configured build key. From a clean directory containing
the source archive, run the following commands. The recipe installs its
build dependencies using Alpine's repositories.

```sh
mkdir main
tar -xf dnsmasq-2.91-r1-source.tar -C main
cd main/dnsmasq
abuild -r -s "$PWD"
```

When dependencies change, review the new packages, update the notices,
replace the matching source archive and refresh the verified pins.

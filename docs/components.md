# Component sources

The [base image](../firmware/README.md) is a pinned ARM64 userspace. The installer uses the existing boot chain, signed kernel and radio firmware on the device. The shipped base has its own build identity and predates the SolioBridge dashboard. A fresh [source build](../linux/README.md#optional-base-rebuild-from-source) has a different digest.

| Component | Source and version information |
| --- | --- |
| Alpine Linux, BusyBox, Mosquitto and system libraries | [Alpine 3.23 package sources](https://gitlab.alpinelinux.org/alpine/aports/-/tree/3.23-stable), [base packages](../linux/apks.json) and [board packages](../linux/hardware-apks.json) |
| Zigbee2MQTT and frontends | [Zigbee2MQTT 2.14.4](https://github.com/Koenkk/zigbee2mqtt/tree/2.14.4) and [locked dependencies](../linux/package-lock.json) |
| Wi-Fi services | [Pinned radio packages](../linux/radio-pack.json) and [builder](../linux/radio-pack.py) |
| Voice prompts | [Flite](https://github.com/festvox/flite) and the [prompt builder](../linux/panel-voice.py) |
| Inter | [Upstream font](https://github.com/rsms/inter) and [included SIL Open Font License](../linux/Inter-LICENSE.txt) |
| Windows installer | [Rust dependencies](../installer/Cargo.toml) and [locked versions](../installer/Cargo.lock), including `backhand` for reading and writing SquashFS images |

Third-party components retain their respective licenses. See the [package inventories, license notices and source archive](../licensing/README.md) for the exact versions and release procedure.

## Desktop installer assets

The Windows installer embeds [public.tar.gz](../installer/assets/public.tar.gz) alongside the base firmware. The archive contains only three Alpine ARM64 programs (`hostapd`, `hostapd_cli` and `dnsmasq`) and eight WAV prompts rendered with CMU Flite’s SLT voice. The installer extracts the [listed radio modules and firmware](../linux/radio-pack.json) from the verified backup of the target bridge and checks their SHA-256 digests locally.

Maintainers can reproduce the archive with [build.py](../installer/assets/build.py). From the repository root, run the following as a regular user on x86-64 Ubuntu 24.04 with `dpkg-deb` and Python 3. Use the pinned Alpine and Ubuntu packages cached in `dev/work/linux/` or allow Internet access to fetch missing packages.

```sh
python3 -B installer/assets/build.py --check
```

This verifies [SHA256SUMS](../installer/assets/SHA256SUMS) and compares the decompressed archive with freshly generated contents. To regenerate both files, omit `--check`. Packaging the installer uses the checked-in files directly.

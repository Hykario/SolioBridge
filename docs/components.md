# Component sources

The [base image](../firmware/README.md) is a pinned ARM64 userspace. The installer uses the existing boot chain, signed kernel and radio firmware on the device. The shipped base has its own build identity and predates the SolioBridge dashboard. A fresh [source build](../linux/README.md#optional-base-rebuild-from-source) has a different digest.

| Component | Source and version information |
| --- | --- |
| Alpine Linux, BusyBox, Mosquitto and system libraries | [Alpine 3.23 package sources](https://gitlab.alpinelinux.org/alpine/aports/-/tree/3.23-stable), [base packages](../linux/apks.json) and [board packages](../linux/hardware-apks.json) |
| Zigbee2MQTT and frontends | [Zigbee2MQTT 2.15.0](https://github.com/Koenkk/zigbee2mqtt/tree/2.15.0), zigbee-herdsman 11.4.3 and [locked dependencies](../linux/package-lock.json) |
| Wi-Fi and SSH services | [Pinned radio packages](../linux/radio-pack.json) and [builder](../linux/radio-pack.py) |
| Voice prompts | [Kokoro Heart](#voice-recordings) and the [prompt builder](../linux/panel-voice.py) |
| Inter | [Upstream font](https://github.com/rsms/inter) and [included SIL Open Font License](../linux/Inter-LICENSE.txt) |
| Desktop installer | [Rust dependencies](../installer/Cargo.toml) and [locked versions](../installer/Cargo.lock), including `backhand` for reading and writing SquashFS images |

Third-party components retain their respective licenses. See the [package inventories, license notices and source archive](../licensing/README.md) for the exact versions and release procedure.

## Desktop installer assets

The signed `.sbu` package contains [public.tar.gz](../installer/assets/public.tar.gz) alongside the base firmware. The archive contains the Alpine ARM64 Wi-Fi tools (`hostapd`, `hostapd_cli`, `dnsmasq`), Dropbear and `dropbearkey` with their two accounting libraries, and 21 WAV clips in the Heart voice. The SSH host key is generated on the bridge when SSH is first enabled. The installer extracts the [listed radio modules and firmware](../linux/radio-pack.json) from the verified backup of the target bridge and checks their SHA-256 digests locally.

Maintainers can reproduce the archive with [build.py](../installer/assets/build.py). From the repository root, run the following as a regular user on x86-64 Ubuntu 24.04 with Python 3.12+. Use the pinned Alpine packages cached in `dev/work/linux/` or allow Internet access to fetch missing packages.

```sh
python3 -B installer/assets/build.py --check
```

This verifies [SHA256SUMS](../installer/assets/SHA256SUMS) and compares the decompressed archive with freshly generated contents. To regenerate both files, omit `--check`. Packaging the installer uses the checked-in files directly.

## Voice recordings

Both firmware builders use the [reviewed mono WAVs](../linux/voice). The [prompt builder](../linux/panel-voice.py) converts them from 24 kHz to 48 kHz stereo PCM16 using the Python standard library. The bridge plays eight setup and reset messages, an IP introduction, ten digits, “dot” and an offline message. Changing the panel driver or recordings requires a full firmware installation. An application-only update leaves those files on the read-only root.

To change the lines, edit the Kokoro pronunciations in `PROMPTS`. Put `onnx/model.onnx`, `voices/af_heart.bin` and `tokenizer.json` from the [pinned ONNX model](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/tree/1939ad2a8e416c0acfeecc08a694d14ef25f2231) together in one local directory using their base names. The recorder checks all three SHA-256 digests. With Python 3.13, NumPy 2.2.0 and ONNX Runtime 1.32.0, run `python -B linux/panel-voice.py --record MODEL_DIR`. This replaces the mono recordings. Listen to each one and a complete address before rebuilding the archive. Review the decompressed tar digest in [verify.py](../licensing/assets/verify.py) when the payload changes.

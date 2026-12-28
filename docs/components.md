# Component sources

The [base image](../firmware/README.md) is a pinned ARM64 userspace. The installer uses the existing boot chain, signed kernel and radio firmware on the device. The shipped base has its own build identity and predates the SolioBridge dashboard. A fresh [source build](../linux/README.md#optional-base-rebuild-from-source) has a different digest.

| Component | Source and version information |
| --- | --- |
| Alpine Linux, BusyBox, Mosquitto and system libraries | [Alpine 3.23 package sources](https://gitlab.alpinelinux.org/alpine/aports/-/tree/3.23-stable), [base packages](../linux/apks.json) and [board packages](../linux/hardware-apks.json) |
| Zigbee2MQTT and frontends | [Zigbee2MQTT 2.14.4](https://github.com/Koenkk/zigbee2mqtt/tree/2.14.4) and [locked dependencies](../linux/package-lock.json) |
| Wi-Fi services | [Pinned radio packages](../linux/radio-pack.json) and [builder](../linux/radio-pack.py) |
| Voice prompts | [Flite](https://github.com/festvox/flite) and the [prompt builder](../linux/panel-voice.py) |
| Inter | [Upstream font](https://github.com/rsms/inter) and [included SIL Open Font License](../linux/Inter-LICENSE.txt) |
| Windows installer | [Rust dependencies](../installer/Cargo.toml) and [locked versions](../installer/Cargo.lock) |

Third-party components retain their respective licenses. See the upstream projects for source and license notices.

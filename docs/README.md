# SolioBridge documentation

**[Install SolioBridge →](install.md)** · [Wiring diagram](hardware/uart-wiring.svg) · [Installer troubleshooting](restore.md) · [Changelog](../CHANGELOG.md)

## Use your bridge

After a [verified installation](install.md#5-disconnect-the-adapter), use Ethernet or Wi-Fi for setup, backups and signed updates. Dashboard updates are available from SolioBridge v1.2.0 onward.

Open [soliobridge.local](https://soliobridge.local/) on the same network. If the name doesn't work, find `soliobridge` on your router and open `https://<bridge-ip>/`. Before signing in, compare the certificate’s SHA-256 fingerprint with `release/access/fingerprint.txt` in your private backup folder. **Stop if they differ.**

| Task | Where to go |
| --- | --- |
| [Set your first password](../linux/README.md#first-password) | **Start setup** on the sign-in page |
| [Pair Zigbee devices](../linux/README.md#storage-and-zigbee2mqtt) | **Overview → Open Zigbee2MQTT → Permit join** |
| [Set up Wi-Fi](../linux/README.md#wi-fi-and-bluetooth) or [change the IP address](../linux/README.md#ipv4-settings) | **Bridge → Network** |
| [Change the local name or clock](../linux/network.md) | **Bridge → General** |
| [Choose a CPU power mode](../linux/README.md#cpu-power) | **Bridge → General → CPU power** |
| [Monitor, update or restart the bridge from an app](api.md) | **Bridge → Security → API tokens** |
| [Add SolioBridge to MQTT and Home Assistant](api.md#mqtt-and-home-assistant) | **Integrations → MQTT broker → SolioBridge on MQTT** |
| [Firmware updates in Home Assistant](api.md#firmware-updates-in-home-assistant) | [Optional notification automation](soliobridge-update.yaml) |
| [Adjust the light or speaker](../linux/README.md#light-button-and-speaker) | **Bridge → Lights & sound** |
| [Connect BTHome sensors](../linux/sensors.md) | **Integrations → Bluetooth** |
| [Share lights, switches, buttons and sensors with Matter](../linux/sensors.md#local-matter-bridge) | **Integrations → Matter → Share** |
| [Test MQTT](../linux/README.md#finding-settings) | **Integrations → MQTT broker → Test connection** |
| [Save or restore Zigbee settings](../linux/README.md#backup-and-restore) | **System → Backup & restore** |
| [Update SolioBridge](../linux/recovery.md#dashboard-updates) | **System → Updates**. Choose a GitHub release or a signed local `.sbu` file. |
| [Update Zigbee2MQTT separately](../linux/recovery.md#dashboard-updates) | **Zigbee2MQTT → Zigbee2MQTT updates** |

On a bridge originally installed with v1.2.0, apply a stable system update with [prerelease support](../linux/recovery.md#development-firmware) before trying a newer beta or release candidate.

## Get back online

- **Lost the network?** Reconnect Ethernet or use the [Wi-Fi setup network](../linux/README.md#wi-fi-and-bluetooth).
- **Forgot your password?** A [physical factory reset](../linux/README.md#physical-factory-reset) erases settings and keeps SolioBridge installed.
- **Interrupted a flash write or want the original firmware?** [Emergency recovery and SONOFF restore](restore.md) require the CH340, wired Ethernet and a complete backup from this bridge. After an interrupted write, use the latest folder.

## Technical guides

- **Hardware** · [Board and serial pads](hardware.md) · [Radios and peripherals](software.md) · [Partition map](usb-flash.md#live-storage-inspection) · [Boot security](usb-flash.md#secure-boot-status)
- **Firmware** · [Build the installer](../firmware/README.md#run-or-package-the-installer) · [Manual setup](../firmware/README.md#manual-installation-and-upgrades) · [Development updates](../linux/recovery.md#development-firmware) · [Command-line recovery](../linux/README.md#write-or-restore-p6)
- **Testing** · [Offline tests](../tests/README.md) · [Virtual lab](../linux/README.md#zigbee2mqtt-gateway) · [Hardware results](usb-flash.md#firmware-readiness-check) · [Recovery experiments](../linux/recovery.md)
- **Project** · [Components](components.md) · [Licenses and sources](../licensing/README.md) · [Continuous integration](../tests/README.md#continuous-integration) · [Roadmap](roadmap.md)

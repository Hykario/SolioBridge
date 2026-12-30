# SolioBridge documentation

**[Install SolioBridge →](install.md)** · [Wiring diagram](hardware/uart-wiring.svg) · [Installer troubleshooting](restore.md) · [Changelog](../CHANGELOG.md)

## Use your bridge

Open [soliobridge.local](https://soliobridge.local/) on the same network. If the name doesn't work, find `soliobridge` on your router and open `https://<bridge-ip>/`. Before signing in, compare the certificate’s SHA-256 fingerprint with `release/access/fingerprint.txt` in your private backup folder. **Stop if they differ.**

| Task | Where to go |
| --- | --- |
| [Set your first password](../linux/README.md#first-password) | **Start setup** on the sign-in page |
| [Pair Zigbee devices](../linux/README.md#storage-and-zigbee2mqtt) | **Overview → Open Zigbee2MQTT → Permit join** |
| [Set up Wi-Fi](../linux/README.md#wi-fi-and-bluetooth) or [change the IP address](../linux/README.md#ipv4-settings) | **Bridge → Network** |
| [Change the local name or clock](../linux/network.md) | **Bridge → General** |
| [Adjust the light or speaker](../linux/README.md#light-button-and-speaker) | **Bridge → Lights & sound** |
| [Connect BTHome sensors](../linux/sensors.md) | **Integrations → Bluetooth** |
| [Share lights, switches, buttons and sensors with Matter](../linux/sensors.md#local-matter-bridge) | **Integrations → Matter → Share** |
| [Test MQTT](../linux/README.md#finding-settings) | **Integrations → MQTT broker → Test connection** |
| [Save or restore Zigbee settings](../linux/README.md#backup-and-restore) | **System → Backup & restore** |
| [Update SolioBridge](../linux/recovery.md#dashboard-updates) | **System → Updates**. Choose a GitHub release or a signed local `.sbu` file. |
| [Update Zigbee2MQTT separately](../linux/recovery.md#dashboard-updates) | **Zigbee2MQTT → Update Zigbee2MQTT** |

## Get back online

- **Lost the network?** Reconnect Ethernet or use the [Wi-Fi setup network](../linux/README.md#wi-fi-and-bluetooth).
- **Forgot your password?** A [physical factory reset](../linux/README.md#physical-factory-reset) erases settings and keeps SolioBridge installed.
- **Want the original firmware?** [Restore SONOFF](restore.md#restore-sonoff) with a complete backup from this bridge. After an interrupted write, use the latest folder.

## Technical guides

- **Hardware** · [Board and serial pads](hardware.md) · [Radios and peripherals](software.md) · [Partition map](usb-flash.md#live-storage-inspection) · [Boot security](usb-flash.md#secure-boot-status)
- **Firmware** · [Build the installer](../firmware/README.md#run-or-package-the-installer) · [Manual setup](../firmware/README.md#manual-installation-and-upgrades) · [Upgrade](usb-flash.md#updating-p6-with-a-personalized-ethernet-build) · [Command-line recovery](../linux/README.md#write-or-restore-p6)
- **Testing** · [Offline tests](../tests/README.md) · [Virtual lab](../linux/README.md#zigbee2mqtt-gateway) · [Hardware results](usb-flash.md#firmware-readiness-check) · [Recovery experiments](../linux/recovery.md)
- **Project** · [Components](components.md) · [Licenses and sources](../licensing/README.md) · [Packaging](../ci/README.md) · [Roadmap](roadmap.md)

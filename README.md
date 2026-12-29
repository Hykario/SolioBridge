<p align="center">
  <img src="docs/assets/soliobridge.png" width="160" height="160" alt="SolioBridge logo">
</p>

<h1 align="center">SolioBridge</h1>
<p align="center"><strong>Run Zigbee2MQTT and Mosquitto directly on a SONOFF Bridge Max Turbo.</strong></p>
<p align="center">
  <a href="firmware/README.md#desktop-installer">Installation</a> ·
  <a href="docs/README.md">Hardware and wiring</a> ·
  <a href="linux/README.md#browser-access-over-ethernet">Dashboard</a> ·
  <a href="firmware/README.md#restore-sonoff">Recovery</a> ·
  <a href="docs/roadmap.md">Roadmap</a>
</p>

SolioBridge runs Zigbee2MQTT, Mosquitto and a local dashboard on the bridge. Use the same login for both web apps over Ethernet or Wi-Fi. Pair and manage Zigbee devices in Zigbee2MQTT. The dashboard can also publish [BTHome sensor readings](linux/sensors.md) to MQTT. No separate computer is needed for everyday use.

SolioBridge’s original code is licensed under the [GNU General Public License, version 3 only](LICENSE) (`GPL-3.0-only`). See [third-party notices and source code](licensing/README.md) for bundled components and their separate terms.

> [!IMPORTANT]
> **SolioBridge 1.0.0 supports Bridge-MT V1.1 with stock V1.1.0, SDK 197 only.** Installation requires opening the enclosure, a 3.3 V USB-to-UART adapter and wired Ethernet. Read the [release notes and limitations](docs/release-1.0.0.md) and [hardware test record](docs/usb-flash.md#firmware-readiness-check) before connecting anything.

## Before you install

The [Windows x64 installer](firmware/README.md#desktop-installer) builds the firmware on your PC. Installation and stock recovery both work over your local network without Internet access, WSL or Python.

1. **Check the hardware.** Match the [board and UART pads](docs/README.md#shield-side) and [disk layout](docs/usb-flash.md#live-storage-inspection). Leave the adapter supply and FLASH jumper disconnected.
2. **Choose the right procedure.** Use the desktop installer on a stock bridge. For an existing installation, [upgrade manually with its current archive](docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) to preserve the device identity. To explore without writing flash, use the [RAM trial](linux/README.md#build-and-try-the-root-in-ram).
3. **Keep the recovery files.** The installer reads the disk twice and checks the captures. Keep the complete archive on separate private storage. Stock recovery requires that archive. The disk captures exclude the separate MG24 coordinator.

SolioBridge installs an ARM64 Alpine filesystem on partition 6 and stores application data in a dedicated directory on partition 8. The original bootloader, signed Linux kernel, partition 7 recovery environment and radio firmware remain in place. The [bundled image](firmware/README.md) is the verified starting point for the installer. **Never send it to the SONOFF updater or write it over the whole disk.**

## First sign-in

Open [soliobridge.local](https://soliobridge.local/) on the same LAN or use the `soliobridge` IPv4 lease on your router. **Compare the certificate fingerprint with the one in your private archive before signing in.** Select **Start setup**, tap the hardware button within 60 seconds and [create your password](linux/README.md#first-password) within five minutes. There is no default password.

| Service | Address | What you can do |
| --- | --- | --- |
| SolioBridge | `https://<bridge-ip>/` | Configure [network details and time](linux/network.md), [IPv4](linux/README.md#ipv4-settings), Bluetooth, light and sound |
| Zigbee2MQTT | `https://<bridge-ip>:8080/` | Pair devices and manage the Zigbee network |
| Ethernet health | `http://<bridge-ip>:8082/health` | Read startup and storage status without entering credentials |

If both network connections are down and Wi-Fi is enabled, join `SolioBridge-Setup-XXXX` and open `https://192.168.4.1/`. Check the certificate before signing in. The [setup network](linux/README.md#wi-fi-and-bluetooth) only allows Wi-Fi configuration.

## Dashboard

Start on **Overview**. On a phone, open the menu to search settings. **Activity log** shows recent service events.

- **Bridge** groups the language, local name and [clock](linux/network.md#clock) under **General**. **Network** shows both links’ MAC, IPv4 and IPv6 addresses. On a mixed Wi-Fi network, choose WPA3 and check the negotiated mode. Use **Lights & sound** to adjust the speaker and **Security** to change the administrator password. A password change signs everyone out of both apps.
- **Integrations** contains **Zigbee2MQTT**, **MQTT broker**, **Bluetooth** and **Matter**. Manage pairing and devices in Zigbee2MQTT. The [sensor guide](linux/sensors.md) covers BTHome and local Matter sharing.
- **System** contains **Backup & restore**, **Diagnostics** and **Updates**. The [encrypted backup](linux/README.md#backup-and-restore) briefly pauses Zigbee2MQTT and saves gateway settings together with the Zigbee network, devices and keys. Restore requires the original HTTPS key and matching coordinator identity. Keep a separate Zigbee2MQTT backup before a [factory reset](linux/README.md#physical-factory-reset). Administrator access, network settings, Bluetooth keys, Matter data and retained MQTT messages are excluded.

The [optional Matter bridge](linux/sensors.md#local-matter-bridge) requires a separate build step. Its commissioning tests and the encrypted BTHome checks used simulated devices. On an installed bridge, **System → Updates** shows the installed version and checks for [signed GitHub updates](linux/recovery.md#signed-github-updates) on request. Installation still runs from the PC. Keep the original p7 recovery filesystem intact. See [maintenance and recovery](linux/recovery.md) for the status of the p8 cache audit and virtual recovery tests.

## Development

| Directory | Contents |
| --- | --- |
| [firmware/](firmware/) | Verified base, checksum, per-device preparation and installer guide |
| [installer/](installer/) | Native Rust desktop installer, hardware checks and recovery |
| [linux/](linux/) | Gateway, dashboard, maintenance tools and ARM64 build scripts |
| [tests/](tests/) | Offline tests, virtual boot checks and explicit hardware checks |
| [docs/](docs/README.md) | Hardware diagrams, storage layout, test results and roadmap |
| [ci/](ci/) | Windows packaging dependencies and build tools |
| `dev/` | Ignored local workspace for `local-backups/`, build outputs and experiments |

Start with the [offline checks](tests/README.md), then see the [QEMU development guide](linux/README.md#zigbee2mqtt-gateway) and [component sources](docs/components.md). Keep private images, backups, keys, device identifiers, network details and raw logs out of commits, issues and pull requests.

SolioBridge is an independent community project. SONOFF and Zigbee2MQTT are referenced to describe hardware and software compatibility.

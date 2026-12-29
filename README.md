<p align="center">
  <img src="docs/assets/soliobridge.png" width="120" height="120" alt="SolioBridge logo">
</p>

<h1 align="center">SolioBridge</h1>
<p align="center"><strong>Run Zigbee2MQTT and Mosquitto on your SONOFF Bridge Max Turbo.</strong></p>
<p align="center">
  <a href="docs/install.md"><strong>Install SolioBridge</strong></a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="docs/release-1.0.1.md">Release notes</a>
</p>

Pair Zigbee devices in Zigbee2MQTT and check sensor readings in the local dashboard. Both share one login. You can turn off your PC after setup.

## Can I install it?

The installer checks [Bridge-MT compatibility](docs/usb-flash.md#firmware-readiness-check) on the device. **Stock V1.1.0** passed physical testing on board V1.1. **V1.2.0 and V1.3.0** passed offline builds and recovery archive checks. Other SONOFF releases can work with the same boot, storage and radio hardware.

You'll need a Windows x64 PC, wired Ethernet and a **3.3 V CH340** USB-to-UART adapter. Installation involves opening the case and [soldering three wires](docs/install.md#2-solder-three-wires). You can switch to Wi-Fi afterward.

**[Start the installation guide →](docs/install.md)** · [See what the installer changes](firmware/README.md#how-the-windows-installer-works)

## Already installed?

| I want to… | Where to go |
| --- | --- |
| Sign in | [Find the dashboard and check its certificate](docs/README.md#use-your-bridge) |
| Pair a device | **Overview → Open Zigbee2MQTT → Permit join** |
| Save my Zigbee network | [Back up devices and settings](linux/README.md#backup-and-restore) |
| Update SolioBridge | [Upgrade with the current backup folder](linux/recovery.md#signed-github-updates) |
| Go back to SONOFF | [Restore the original firmware](docs/restore.md#restore-sonoff) |

---

Independent community project · [Roadmap](docs/roadmap.md) · [Technical guides](docs/README.md#technical-guides) · [GPL-3.0-only](LICENSE) · [Third-party notices and sources](licensing/README.md)

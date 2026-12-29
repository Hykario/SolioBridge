# SolioBridge 1.0.0

SolioBridge runs Zigbee2MQTT 2.14.4, Mosquitto and a local HTTPS dashboard on the SONOFF Bridge Max Turbo. The installer checks [Bridge-MT compatibility](usb-flash.md#firmware-readiness-check). Stock V1.1.0 was tested on board V1.1. V1.2.0 and V1.3.0 were tested offline.

**[Install on Windows](install.md)** · [Upgrade an existing installation](usb-flash.md#updating-p6-with-a-personalized-ethernet-build) · [Restore SONOFF](restore.md#restore-sonoff)

## What’s included

- Local setup with physical button confirmation, English and German controls, a shared login and service diagnostics.
- Ethernet and Wi-Fi with DHCP, static IPv4 and timed rollback. Use the printed certificate fingerprint in your archive to check [soliobridge.local](https://soliobridge.local/) before signing in.
- Zigbee2MQTT device management, local MQTT, encrypted same-bridge backup and restore, and [BTHome sensor support](../linux/sensors.md).
- **System → Updates** checks for newer stable versions on GitHub. The installed software verifies an Ed25519 signature over the update manifest. [Installation still requires a PC](../linux/recovery.md#signed-github-updates), the matching private archive, Ethernet and UART.

## Downloads

For Windows, download only the installer and `SHA256SUMS` from [release 1.0.0](https://github.com/Hykario/SolioBridge/releases/tag/v1.0.0). The signed package contains source code and build inputs. Never flash the archive directly.

| File | Purpose |
| --- | --- |
| `SolioBridge-Installer.exe` | Standalone Windows x64 installer and SONOFF recovery |
| `SolioBridge-BridgeMT-V1.1.tar.gz` | Public sources for the personalized upgrade |
| `SolioBridge-BridgeMT-V1.1.json` | Signed board, SDK, kernel, version, archive length and SHA-256 |
| `SolioBridge-Third-Party-Sources.tar` | Matching dependency sources, recipes and notices |
| `SHA256SUMS` | Checksums for the other four downloads |

## Limitations

The original bootloader, signed Linux 6.1.111-rt42 kernel, p7 recovery and radio firmware remain in place. SolioBridge updates do not patch those components. Keep the bridge on a trusted LAN. The standard installer excludes the optional experimental Matter runtime. See the [hardware test record](usb-flash.md#firmware-readiness-check) and [remaining hardware tests](roadmap.md) for the distinction between physical and simulated coverage.

SolioBridge’s original code uses [GPL-3.0-only](../LICENSE). Bundled dependencies retain their [individual licenses and notices](../licensing/README.md).

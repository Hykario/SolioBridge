# SolioBridge 1.0.0

SolioBridge runs Zigbee2MQTT 2.14.4, Mosquitto and a local HTTPS dashboard on the SONOFF Bridge Max Turbo. This release targets **Bridge-MT V1.1 with stock firmware 1.1.0 and SDK 197**. Check the [board photos](README.md#shield-side) before opening the enclosure.

## Install, upgrade or restore

- **From SONOFF**, use the [Windows x64 installer](../firmware/README.md#desktop-installer). Compare its SHA-256 with the installer entry in `SHA256SUMS`. Use a 3.3 V USB-to-UART adapter and wired Ethernet. Leave the adapter supply disconnected. Keep power connected through write and verification.
- **From a development build**, save a [dashboard backup](../linux/README.md#backup-and-restore) and follow the [personalized upgrade procedure](usb-flash.md#updating-p6-with-a-personalized-ethernet-build) with your current archive. Keep the latest attempted archive even if the upgrade stops. The Windows installer is for stock installation and recovery.
- **To return to SONOFF**, use [Restore SONOFF](../firmware/README.md#restore-sonoff) with the matching private archive. This restores the original disk data, including p8. The MG24 radio has separate storage. A disk image alone cannot recover a lost Zigbee network.

Keep the complete private backup in a second secure location. If Windows redirects Documents to cloud storage, that service may sync the backup. Never attach backups, credentials or personalized firmware to public issues.

## What’s included

- Local setup with physical button confirmation, English and German controls, a shared login and service diagnostics.
- Ethernet and Wi-Fi with DHCP, static IPv4 and timed rollback. Use the printed certificate fingerprint in your archive to check [soliobridge.local](https://soliobridge.local/) before signing in.
- Zigbee2MQTT device management, local MQTT, encrypted same-bridge backup and restore, and [BTHome sensor support](../linux/sensors.md).
- **System → Updates** checks for newer stable versions on GitHub. The installed software verifies an Ed25519 signature over the update manifest. [Installation still requires a PC](../linux/recovery.md#signed-github-updates), the matching private archive, Ethernet and UART.

## Downloads

Use all files from the same [GitHub release](https://github.com/Hykario/SolioBridge/releases). The signed package contains the public source and build inputs. Never flash the archive directly.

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

# Changelog

## Unreleased

### Features

- [Choose a CPU power mode](linux/README.md#cpu-power) under **Bridge → General**.
- Track the last minute of CPU load and average clock speed under **General** and **Diagnostics**. Readings refresh every second.
- Power saving can drop to 200 MHz. Both automatic modes use longer sampling intervals to reduce boosts from brief activity.
- The bridge starts the gateway at 1,500 MHz and switches to your saved CPU mode once the gateway is running.
- [Monitor and control SolioBridge](docs/api.md) from local apps with revocable API tokens.
- Publish bridge status to MQTT with optional Home Assistant discovery and panel controls.
- Use one friendly name for the bridge MQTT topic and Home Assistant device.
- Optionally update Home Assistant entity IDs when renaming the bridge.
- See the live MQTT connections for Zigbee2MQTT and SolioBridge.
- Restart the bridge from MQTT and Home Assistant.
- Restart Zigbee2MQTT from the API, MQTT and Home Assistant.
- Install signed bridge firmware from the API and MQTT.
- [See and install firmware updates in Home Assistant](docs/api.md#firmware-updates-in-home-assistant).
- Update Zigbee2MQTT and zigbee-herdsman together without changing SolioBridge or MG24 firmware.

### Changes

- New installations and full system updates include Zigbee2MQTT 2.15.0 and zigbee-herdsman 11.4.3.
- Manage Zigbee2MQTT updates and the daily schedule directly on the Zigbee2MQTT page.
- See when a newer Zigbee2MQTT version is awaiting a signed package.
- Track downloads and local uploads with a progress bar, percentage and target version.

### Bug fixes

- Allow more time for dashboard sign-in and password changes at low CPU speeds.
- Windows and Linux installers now accept signed beta packages with the updated Zigbee software.
- Checking for bridge updates no longer invalidates a Zigbee2MQTT download on the other page.

## [v1.2.1](https://github.com/Hykario/SolioBridge/releases/tag/v1.2.1)

### Features

- Schedule [system and Zigbee2MQTT updates](https://github.com/Hykario/SolioBridge/blob/v1.2.1/linux/recovery.md#automatic-updates) independently in the bridge’s time zone.
- Install [signed beta and release candidate packages](https://github.com/Hykario/SolioBridge/blob/v1.2.1/linux/recovery.md#development-firmware) from the dashboard, including on v1.2.0 bridges upgraded to this release.
- Sign in over [SSH](https://github.com/Hykario/SolioBridge/blob/v1.2.1/linux/README.md#ssh-access) with ECDSA NIST P-384 or Ed25519 keys.
- Allow root login from **Security → SSH access** using the existing SSH password and all authorized keys.
- Keep existing Zigbee pairings when installing SolioBridge on a SONOFF bridge.
- Search devices and readings in the Matter quick list, filter by sharing status and switch sharing on or off.
- Control Zigbee lights through Matter, including brightness and color on supported lights.
- Share door and window contact states with your Matter controller.
- Use occupancy changes in Matter automations.
- Share light sensor readings in lux.
- Pair a controller by scanning a QR code or entering the manual code. Both disappear when pairing closes.

### Changes

- Use consistent switches, buttons and confirmations across the English and German dashboard.
- Find serial, network and time server settings under **Advanced** or **Network details**.
- Switch Zigbee2MQTT on or off from **Overview** or **Zigbee2MQTT**.
- Turn off **Live** to pause the activity log.
- The [local Matter bridge](https://github.com/Hykario/SolioBridge/blob/v1.2.1/linux/sensors.md#local-matter-bridge) is out of experimental status. Pair it with a controller that accepts Matter developer devices.
- Share more than 16 Matter endpoints. SolioBridge sets no fixed count limit. Capacity depends on the bridge and controller.

### Bug fixes

- Keep dashboard buttons aligned when German labels wrap onto two lines.
- The `bridge-hardware button` diagnostic now reads the front button from the correct input device.
- Return to the built-in dashboard if a stored update is damaged on a new installation.
- Translate the update validation message in the German dashboard.
- Hide activity log lines that contain a BTHome bindkey label.
- Open Zigbee2MQTT directly after installation and restarts without repeating onboarding.
- Find supported devices beyond the first 256 entries in the Zigbee2MQTT device list.

### Installation

- On v1.2.0, check that Zigbee2MQTT is **Running** before installing the [full system update](https://github.com/Hykario/SolioBridge/blob/v1.2.1/linux/recovery.md#dashboard-updates) from **Updates**.
- For earlier versions, follow the [base firmware upgrade guide](https://github.com/Hykario/SolioBridge/blob/v1.2.1/docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build).
- For a [new installation](https://github.com/Hykario/SolioBridge/blob/v1.2.1/docs/install.md), download the [signed firmware](https://github.com/Hykario/SolioBridge/releases/download/v1.2.1/SolioBridge-v1.2.1.sbu) and the installer for [Windows x64](https://github.com/Hykario/SolioBridge/releases/download/v1.2.1/SolioBridge-Installer.exe) or [Linux x64](https://github.com/Hykario/SolioBridge/releases/download/v1.2.1/SolioBridge-Installer-linux-x64.tar.gz).

## [v1.2.0](https://github.com/Hykario/SolioBridge/releases/tag/v1.2.0)

### Installation and upgrades

- **Upgrading from v1.0.x or v1.1.0?** Keep your original installer backup and follow the [one-time base firmware upgrade guide](https://github.com/Hykario/SolioBridge/blob/v1.2.0/docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build). The old dashboard cannot install this upgrade.
- **New installation?** Download the [signed firmware package](https://github.com/Hykario/SolioBridge/releases/download/v1.2.0/SolioBridge-v1.2.0.sbu) and the matching installer for [Windows x64](https://github.com/Hykario/SolioBridge/releases/download/v1.2.0/SolioBridge-Installer.exe) or [Linux x64](https://github.com/Hykario/SolioBridge/releases/download/v1.2.0/SolioBridge-Installer-linux-x64.tar.gz).

### Features

- Share Zigbee switches, smart buttons and temperature or humidity readings with a local controller using the experimental [Matter bridge](https://github.com/Hykario/SolioBridge/blob/v1.2.0/linux/sensors.md#local-matter-bridge).
- Install future [signed system updates](https://github.com/Hykario/SolioBridge/blob/v1.2.0/linux/recovery.md#dashboard-updates) from GitHub or a local `.sbu` file in **Updates**.
- Update Zigbee2MQTT separately from its own page using a compatible SolioBridge release.
- Automatically return to the previous software and data if an update fails its startup checks.

### Changes

- See one SolioBridge version for the system, dashboard and gateway in **Updates**.
- Find light, speaker and IP announcement controls beside their status in **Lights & sound**.
- Adjust speaker volume in 1% steps. Set it to 0% to mute all tones and voice prompts.
- Use the installer backup folder for [SONOFF update cache cleanup](https://github.com/Hykario/SolioBridge/blob/v1.2.0/linux/recovery.md#downloaded-ota-cache-on-p8). The tool checks stock recovery before and after removal.

### Resources

- [Checksums](https://github.com/Hykario/SolioBridge/releases/download/v1.2.0/SHA256SUMS) · [Install](https://github.com/Hykario/SolioBridge/blob/v1.2.0/docs/install.md) · [Restore SONOFF](https://github.com/Hykario/SolioBridge/blob/v1.2.0/docs/restore.md#restore-sonoff)
- [License](https://github.com/Hykario/SolioBridge/blob/v1.2.0/LICENSE) · [Source guide](https://github.com/Hykario/SolioBridge/blob/v1.2.0/licensing/README.md) · [Third-party sources](https://github.com/Hykario/SolioBridge/releases/download/v1.2.0/SolioBridge-Third-Party-Sources.tar)

## [v1.1.0](https://github.com/Hykario/SolioBridge/releases/tag/v1.1.0)

### Features

- Install SolioBridge from a Linux x64 PC.
- Apply signed [dashboard and gateway updates](https://github.com/Hykario/SolioBridge/blob/v1.1.0/linux/recovery.md#offline-application-updates) offline from your browser.
- Enable [SSH access](https://github.com/Hykario/SolioBridge/blob/v1.1.0/linux/README.md#ssh-access) with a separate password or an Ed25519 key. SSH is off by default.
- Turn on [Read IP address on tap](https://github.com/Hykario/SolioBridge/blob/v1.1.0/linux/README.md#light-button-and-speaker) to hear the bridge’s IPv4 address.

### Changes

- All desktop installers use the same signed `.sbu` firmware package.
- The installer now tests the dashboard, Zigbee2MQTT and MQTT in RAM without a button press.
- New installations sync the clock with `time.cloudflare.com` by default. Upgrades keep your saved settings.
- Setup and reset prompts use a new English voice.

### Downloads

- **Upgrading from v1.0.x?** Follow the [full firmware upgrade guide](https://github.com/Hykario/SolioBridge/blob/v1.1.0/linux/recovery.md#signed-github-updates) once to enable offline updates.
- **New installation?** Download the [signed firmware package](https://github.com/Hykario/SolioBridge/releases/download/v1.1.0/SolioBridge-v1.1.0.sbu) and one installer for [Windows x64](https://github.com/Hykario/SolioBridge/releases/download/v1.1.0/SolioBridge-Installer.exe) or [Linux x64](https://github.com/Hykario/SolioBridge/releases/download/v1.1.0/SolioBridge-Installer-linux-x64.tar.gz).
- [Checksums](https://github.com/Hykario/SolioBridge/releases/download/v1.1.0/SHA256SUMS) · [Install](https://github.com/Hykario/SolioBridge/blob/v1.1.0/docs/install.md) · [Restore SONOFF](https://github.com/Hykario/SolioBridge/blob/v1.1.0/docs/restore.md#restore-sonoff)
- [License](https://github.com/Hykario/SolioBridge/blob/v1.1.0/LICENSE) · [Source guide](https://github.com/Hykario/SolioBridge/blob/v1.1.0/licensing/README.md) · [Third-party sources](https://github.com/Hykario/SolioBridge/releases/download/v1.1.0/SolioBridge-Third-Party-Sources.tar)

## [v1.0.1](https://github.com/Hykario/SolioBridge/releases/tag/v1.0.1)

### Features

- SONOFF restore saves an encrypted [JSON backup](https://github.com/Hykario/SolioBridge/blob/v1.0.1/docs/restore.md#soliobridge-backup-files) when SolioBridge data is present.
- New backups show the original SONOFF firmware version when detected.

### Changes

- **Start SONOFF restore** is now the only confirmation.
- The installer recognizes SONOFF V1.2.0 and V1.3.0 radio files. Both were tested offline only.

### Bug fixes

- Older backups from the same bridge can pass verification after a larger SolioBridge update.
- The dashboard shows when to retry after GitHub limits update checks.

### Downloads

- [Windows installer](https://github.com/Hykario/SolioBridge/releases/download/v1.0.1/SolioBridge-Installer.exe) · [Checksums](https://github.com/Hykario/SolioBridge/releases/download/v1.0.1/SHA256SUMS) · [Install](https://github.com/Hykario/SolioBridge/blob/v1.0.1/docs/install.md) · [Restore SONOFF](https://github.com/Hykario/SolioBridge/blob/v1.0.1/docs/restore.md#restore-sonoff)
- [Upgrade guide](https://github.com/Hykario/SolioBridge/blob/v1.0.1/linux/recovery.md#signed-github-updates) · Never flash the signed archive directly.
- [License](https://github.com/Hykario/SolioBridge/blob/v1.0.1/LICENSE) · [Source guide](https://github.com/Hykario/SolioBridge/blob/v1.0.1/licensing/README.md) · [Third-party sources](https://github.com/Hykario/SolioBridge/releases/download/v1.0.1/SolioBridge-Third-Party-Sources.tar)

## [v1.0.0](https://github.com/Hykario/SolioBridge/releases/tag/v1.0.0)

First stable release for the **SONOFF Bridge Max Turbo** ([Bridge-MT V1.1](https://github.com/Hykario/SolioBridge/blob/b6858da48df350c89b8dee2b67a5b1f15357a42b/docs/README.md#shield-side), stock firmware 1.1.0, SDK 197).

### Features

- Zigbee2MQTT 2.14.4 and a local Mosquitto MQTT broker
- Ethernet and WPA2/WPA3 Wi-Fi with DHCP or static IPv4
- BTHome Bluetooth sensors
- Encrypted Zigbee backup and restore on the same bridge
- Local HTTPS dashboard in English and German
- Checks for signed updates on GitHub

### Installation

For a first install, download `SolioBridge-Installer.exe` for Windows x64 and verify it against `SHA256SUMS`. You’ll need Ethernet and a 3.3 V USB-to-UART adapter. Keep both backups for recovery.

[Installation](https://github.com/Hykario/SolioBridge/blob/b6858da48df350c89b8dee2b67a5b1f15357a42b/firmware/README.md#desktop-installer) · [Upgrade](https://github.com/Hykario/SolioBridge/blob/b6858da48df350c89b8dee2b67a5b1f15357a42b/docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) · [Restore SONOFF](https://github.com/Hykario/SolioBridge/blob/b6858da48df350c89b8dee2b67a5b1f15357a42b/firmware/README.md#restore-sonoff) · [GPL-3.0-only](https://github.com/Hykario/SolioBridge/blob/b6858da48df350c89b8dee2b67a5b1f15357a42b/LICENSE) · [Third-party sources](https://github.com/Hykario/SolioBridge/blob/b6858da48df350c89b8dee2b67a5b1f15357a42b/licensing/README.md)

# SolioBridge roadmap for Bridge-MT V1.1

## Features

- **[Recovery without a serial adapter](../linux/recovery.md#standalone-recovery-candidate)** — Provide a way to restore stock from a working bridge over Ethernet while preserving the original backups, unmounted partition checks and whole-disk readback. Keep the independent factory recovery path for hardware failures.

## Tests

These checks require a physical bridge. See the [hardware test record](usb-flash.md#firmware-readiness-check) and [test procedures](../tests/README.md#physical-checks).

Use an isolated network and a spare bridge with verified backups for disruptive tests. Keep factory p7 intact. A [disk backup](software.md#what-is-backed-up) does not capture the separate MG24 coordinator.

### Matter hardware checks for v1.2.1

Test the [local Matter bridge](../linux/sensors.md#local-matter-bridge) with a physical controller.

- **Lights** — Compare on/off, brightness and color commands with the actual lamps and Zigbee2MQTT state.
- **Sensors** — Compare contact, occupancy and illuminance readings with physical sensors.
- **Pairing** — Commission by QR and manual code on Ethernet and Wi-Fi. Check IPv6 and mDNS discovery. Verify both codes disappear on success, cancellation and timeout.
- **Capacity** — Share more than 16 endpoints with Zigbee2MQTT and Mosquitto active. Measure peak RAM, free p8 space and p8 writes. Check Zigbee traffic during commissioning and test controls, button automations and sensor reports after reboot without pairing again.

### Priorities

1. **[BTHome sensors](https://github.com/Hykario/SolioBridge/issues/5)** — Compare readings and units from a physical sensor with the dashboard and MQTT after reboot. For an encrypted sensor, check the live logs, exported files and MQTT traffic for bindkey exposure.
2. **[Pairings and restore after p8 cleanup](../linux/recovery.md#downloaded-ota-cache-on-p8)** — On a bridge with a paired device, cold-boot after cleanup, check both factory MACs and confirm a fresh MQTT event. Restore SONOFF from the installer backup and verify the result.
3. **[Independent recovery](../linux/recovery.md#standalone-recovery-candidate)** — On spare hardware, prove boot without p6 or p7 and restoration of unmounted p7 before considering a replacement. Verify the full upgrade and recovery cycle.

### Network and dashboard

- **[Local name](../linux/network.md#local-name)** — Resolve `soliobridge.local` over Wi-Fi. Rename and reboot, then verify the name and HTTPS fingerprint. Test two bridges with the same default name.
- **[Administrator password](../linux/README.md#first-password)** — Change the password and reboot. Verify that only the new password works in both web apps and that settings and pairings survive.
- **[Network details](../linux/network.md#verification)** — Compare the dashboard’s link state, MAC and IP addresses with both interfaces during disconnects, reconnects and IPv4-only operation.
- **English and German** — Verify recovery guidance for a missing configuration on a spare bridge. Check the German validation message during an update trial. Both paths have only been tested offline.

### Installation, updates and access

- **[SSH root login](../linux/README.md#ssh-access)** — Verify that the switch survives a reboot, that both accounts accept the SSH password and a P-384 key, and that turning off root login closes the session and leaves `solio` available.
- **[Desktop installers](install.md)** — Verify the signed package’s automatic RAM trial on Windows and Linux x64. Test installation, full disk readback and [SONOFF restore](restore.md#restore-sonoff) from Linux. Confirm a paired device works after recovery.
- **[Dashboard updates](../linux/recovery.md#dashboard-updates)** — On the original v1.2.0 p6 loader, test a GitHub update from the previous release and both GitHub and local packages across skipped releases. Check zram readback and network access on those paths. Verify cold boot, peak RAM, free p8 space, retained MQTT messages and paired-device traffic for each path, including the direct local upgrade.
- **[Development firmware](../linux/recovery.md#development-firmware)** — With UART disconnected, test a signed prerelease from a new installation and from an original v1.2.0 installation after a stable dashboard upgrade. Verify cold boot, both RAM disk readbacks on the latter, free memory and p8 space, HTTPS identity, saved network and paired device traffic. Confirm a subsequent RC and stable update.
- **[Scheduled updates](../linux/recovery.md#automatic-updates)** — With the dashboard closed, check each schedule’s local start time, restart and saved result. Verify that a service-only update leaves the system version unchanged and that Zigbee and MQTT resume.
- **[Rollback](../linux/recovery.md#data-and-rollback)** — On an isolated spare, interrupt a trial during the data switch and force a failed gateway startup. Compare settings, keys and the paired database with the pre-update state. Physical power-loss recovery remains unverified.

## Completed

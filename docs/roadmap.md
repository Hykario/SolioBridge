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

- [x] **[Continuous integration](../tests/README.md#continuous-integration)** — Added shared checks to GitHub and GitLab. Verified the pipeline definitions and ran the checks locally. Linux Chromium caught a German button layout issue. Verified the fix on Linux and Windows.
- [x] **[Code organization and offline checks](../tests/README.md)** — Documented modular design and language checks. Separated dashboard controls, HTTP and MQTT services, Wi-Fi profiles, installer stages and recovery transfers. The Linux builder and desktop installer share the firmware manifest. Verified the Windows build and dashboard offline. ARM64 QEMU verified the signed update, zram readbacks, rollback and unprivileged access to the new modules and dashboard files.
- [x] **[Personalized beta loader](usb-flash.md#personalized-loader-upgrade-to-v121-beta2)** — Installed v1.2.1-beta.2 on the physical Bridge-MT after a RAM trial and recovery rehearsal. Verified the full 480 MiB readback, authenticated reboot, persistent storage, running Zigbee2MQTT and both HTTPS sign-in pages.
- [x] **[Dashboard upgrades without UART](../linux/recovery.md#development-firmware)** — A signed stable system on the [original v1.2.0 loader](../tests/test_installed_loader.cjs) handled later beta, RC, stable and standalone Zigbee2MQTT updates in offline tests. The pairing database survived interrupted updates and a retry after package damage. ARM64 QEMU verified both RAM disk readbacks and committed a trial after four health checks. Physical checks remain above.
- [x] **[Dashboard controls](../tests/README.md#browser-and-protocol-tests)** — Simplified English and German setup and settings. Verified shared switches, button sizes, keyboard controls, confirmation dialogs and advanced settings in offline Chromium at 320, 390 and 1,280 pixels.
- [x] **Bridge-MT V1.1** — The operator tested the [speaker](software.md#peripheral-support-on-the-stock-kernel), [Zigbee devices](usb-flash.md#live-dashboard-checks-on-v121), [clock synchronization](../linux/network.md#verification) and [Wi-Fi](../linux/network.md#wi-fi) on the physical bridge and confirmed all four worked.
- [x] **[Diagnostics](usb-flash.md#live-dashboard-checks-on-v121)** — Matched the installed build, service state and categorized events against the running bridge. Verified the external MQTT connection.
- [x] **[Network and clock](../linux/network.md#verification)** — Verified wired mDNS, IPv4 and IPv6, the archived certificate on both HTTPS ports, both factory MACs, disconnected Wi-Fi status and synchronized event times.
- [x] **[English and German dashboard](usb-flash.md#live-dashboard-checks-on-v121)** — Checked backup and reset instructions and invalid file errors on the bridge at 320 and 1,280 pixels. Fixed the German update validation message and verified it offline.
- [x] **[Local dashboard update](../linux/recovery.md#data-and-rollback)** — The physical bridge upgraded from v1.2.0 to the signed v1.2.1 development build and passed startup validation. HTTPS identity, persistent storage, Zigbee2MQTT and MQTT were verified.
- [x] **[Signed development firmware](../linux/recovery.md#development-firmware)** — Verified the signed v1.2.1-beta.1 package and booted the personalized image in ARM64 QEMU. Offline tests cover beta and RC ordering, rejection by the original loader, readback, rollback and a subsequent stable upgrade.
- [x] **[Scheduled automatic updates](../linux/recovery.md#automatic-updates)** — Added separate daily system and Zigbee2MQTT schedules. Offline tests cover compatible release selection, clock changes, simultaneous checks, restarts and suspension of the affected schedule after rollback.
- [x] **[SSH root login](../linux/README.md#ssh-access)** — Verified the same Ed25519 key for `solio` and `root` on the [physical bridge](usb-flash.md#personalized-loader-upgrade-to-v121-beta2). ARM64 QEMU verified both accounts with password, Ed25519 and P-384 authentication, default root rejection and session closure on disable. Offline Chromium verified both commands and the switch in English and German.

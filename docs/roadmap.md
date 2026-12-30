# SolioBridge roadmap for Bridge-MT V1.1

## Matter hardware checks for v1.2.1

The [local Matter bridge](../linux/sensors.md#local-matter-bridge) adds six device types and QR pairing. Verify these on Bridge-MT V1.1 with a physical controller.

- **Lights** — Check power on On/Off Light, brightness on Dimmable Light and color on Extended Color Light. Compare controller commands with the actual lamp and Zigbee2MQTT state.
- **Sensors** — Check open and closed states on Contact Sensor, occupancy changes on Occupancy Sensor and lux readings on Light Sensor.
- **Pairing** — Try QR and manual pairing over Ethernet and Wi-Fi. Check IPv6 and mDNS discovery. Verify both codes disappear on success, cancellation and timeout.
- **Capacity** — Test more than 16 shared endpoints with Zigbee2MQTT and Mosquitto active. Record peak RAM, free p8 space and p8 writes. Confirm Zigbee traffic continues during commissioning and repeat switch control, button automations and sensor reports after reboot without pairing again.

## Remaining hardware tests

These checks need a physical bridge. See the [hardware test record](usb-flash.md#firmware-readiness-check) for completed work and the [test guide](../tests/README.md#physical-checks) for procedures.

Use an isolated network and a spare bridge with verified backups for disruptive tests. Keep factory p7 intact. A [disk backup](software.md#what-is-backed-up) does not capture the separate MG24 coordinator.

### Priorities

1. **[BTHome sensors](../linux/sensors.md#receive-bthome-v2-readings)** — Compare physical sensor readings and units with the dashboard and MQTT after reboot. Verify that bindkeys stay out of logs, dashboard exports, diagnostics and MQTT.
2. **[p8 cache cleanup](../linux/recovery.md#downloaded-ota-cache-on-p8)** — Repeat with a paired Zigbee device. After a cold boot, check both factory MACs and a fresh MQTT event from that device. Verify a physical SONOFF restore from the installer backup after cleanup.
3. **[Independent recovery](../linux/recovery.md#standalone-recovery-candidate)** — The physical p6 boot, factory address checks and full stock readback in RAM passed with p7 unmounted. Before considering a replacement, prove boot without p6 or p7, restoration of unmounted p7 and full upgrade and recovery on spare hardware.

### Network and dashboard

- **[Local name](../linux/network.md#local-name)** — Resolve `soliobridge.local` over Wi-Fi. Rename and reboot, then verify the name and HTTPS fingerprint. Test two bridges with the same default name.
- **[Diagnostics](../linux/README.md#backup-and-restore)** — Compare the downloaded build details, event categories and service status with the running bridge.
- **[Administrator password](../linux/README.md#first-password)** — Change the password and reboot. Verify that only the new password works in both web apps and that settings and pairings survive.
- **[Network details](../linux/network.md#verification)** — Compare link state, MAC and IP addresses with both live interfaces through disconnects, reconnects and IPv4-only operation. Check Wi-Fi reconnection on a WPA3-only router.
- **[Clock](../linux/network.md#clock)** — Verify automatic sync on a fresh install after a cold boot. Boot offline, restore connectivity and compare service timestamps with a trusted clock.
- **[Speaker and button](../linux/README.md#light-button-and-speaker)** — Listen for the correct IPv4 address on tap. Check startup and notification sounds at 1%, an intermediate level and 100%. Verify silence at 0%, visual cues and persistence after reboot.
- **English and German** — Review error messages and recovery instructions on the installed build at mobile and desktop widths.

### Installation, updates and access

- **[Desktop installers](install.md)** — Verify the automatic RAM trial with the signed `.sbu` on Windows and Linux x64. Exercise installation, full disk readback and [SONOFF restore](restore.md#restore-sonoff) from Linux. Check paired-device operation after recovery.
- **[Stock firmware](usb-flash.md#offline-stock-firmware-tests)** — On units running SONOFF V1.2.0 and V1.3.0, verify installation, boot, radio operation and restoration.
- **[Dashboard updates](../linux/recovery.md#dashboard-updates)** — Keep routine upgrades in the dashboard. Test GitHub and offline updates on the original v1.2.0 p6 loader, both from the previous release and after skipping releases. Check zram readback, cold boot, peak memory, free p8 space, network access, retained MQTT messages and paired devices after each update.
- **[Rollback](../linux/recovery.md#data-and-rollback)** — On an isolated spare, interrupt a trial during the data switch and force a failed gateway startup. Compare settings, keys and the paired database with the pre-update state. Physical power-loss recovery remains unverified.
- **[SSH](../linux/README.md#ssh-access)** — Test password and key access, host fingerprint persistence after reboot and session termination when SSH is disabled.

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

- **[CPU power](../linux/README.md#cpu-power)** — With Manual 200 MHz and Power saving saved separately, verify that a cold boot and a gateway restart hold 1,500 MHz until Running, then restore the selected setting. Check the graph against kernel counters during transitions, compare response to sustained load in automatic modes and measure dashboard overhead at 200 MHz.
- **[Bridge integrations](api.md)** — Check Wi-Fi access and token persistence across a cold boot. Verify discovery, renaming with and without entity ID changes, availability, panel controls, restart buttons, firmware notification, installation and removal with a live Home Assistant instance on an external broker.
- **[Local name](../linux/network.md#local-name)** — Resolve `soliobridge.local` over Wi-Fi. Rename and reboot, then verify the name and HTTPS fingerprint. Test two bridges with the same default name.
- **[Administrator password](../linux/README.md#first-password)** — Change the password and reboot. Verify that only the new password works in both web apps and that settings and pairings survive.
- **[Network details](../linux/network.md#verification)** — Compare the dashboard’s link state, MAC and IP addresses with both interfaces during disconnects, reconnects and IPv4-only operation.
- **English and German** — Verify recovery guidance for a missing configuration on a spare bridge. Check the German validation message during an update trial. Both paths have only been tested offline.

### Installation, updates and access

- **Zigbee2MQTT startup** — Investigate [MG24 acknowledgement timeouts](software.md#cpu-frequency-scaling) and the adapter disconnect observed at 1,500 MHz. Versions v1.2.2-beta.8 through beta.11 each needed one automatic retry before passing validation. Capture the full startup sequence during the next signed system update.
- **Zigbee2MQTT 2.15.0** — Verify the committed service after a cold power cycle and check live device traffic. Exercise failed service startup and rollback on a spare bridge.
- **[SSH root login](../linux/README.md#ssh-access)** — Verify that the switch survives a reboot, that both accounts accept the SSH password and a P-384 key, and that turning off root login closes the session and leaves `solio` available.
- **[Desktop installers](install.md)** — Verify the signed package’s automatic RAM trial on Windows and Linux x64. Test installation, full disk readback and [SONOFF restore](restore.md#restore-sonoff) from Linux. Confirm a paired device works after recovery.
- **[Dashboard updates](../linux/recovery.md#dashboard-updates)** — On the original v1.2.0 p6 loader, test a GitHub update from the previous release and both GitHub and local packages across skipped releases. Check zram readback and network access on those paths. Verify cold boot, peak RAM, free p8 space, retained MQTT messages and paired-device traffic for each path, including the direct local upgrade.
- **[Development firmware](../linux/recovery.md#development-firmware)** — With UART disconnected, test a signed prerelease from a new installation and from an original v1.2.0 installation after a stable dashboard upgrade. Verify cold boot, both RAM disk readbacks on the latter, free memory and p8 space, HTTPS identity, saved network and paired device traffic. Confirm a subsequent RC and stable update.
- **[Scheduled updates](../linux/recovery.md#automatic-updates)** — With the dashboard closed, check each schedule’s local start time, restart and saved result. Verify that a service-only update leaves the system version unchanged and that Zigbee and MQTT resume.
- **[Rollback](../linux/recovery.md#data-and-rollback)** — On an isolated spare, interrupt a trial during the data switch and force a failed gateway startup. Compare settings, keys and the paired database with the pre-update state. Physical power-loss recovery remains unverified.

## Completed

- **[Gateway startup clock](../linux/README.md#cpu-power)** — Hold 1,500 MHz through gateway startup and retries, then apply the saved mode on Running. Offline tests cover all four modes, settings changes during startup, independent supervisor restarts and failed handoffs.
- **[CPU power](software.md#cpu-frequency-scaling)** — Added four modes and live frequency under Bridge → General. On V1.1 all 13 manual speeds matched readback. The physical beta.9 → beta.10 update passed readback and startup validation with 59 pairings intact. Verified saved Balanced mode and live scaling. Subsequent offline tests cover the 200 MHz Power saving minimum, 100/200 ms sampling intervals and rollback.
- **[CPU graph](../linux/README.md#cpu-power)** — General and Diagnostics show one minute of load and time-weighted frequency at one-second intervals. Offline tests cover brief boosts, missing counters, resets and both languages and themes on desktop and mobile. The physical beta.10 → beta.11 update passed readback and startup validation after one gateway retry at 1,500 MHz. Verified all 59 pairings, sign-in and graph readings at Manual 200 MHz and observed intermediate averages in Power saving.
- **[Board sensor inventory](software.md#real-time-clock-and-sensor-inputs)** — Checked V1.1 PCB and enclosure photos and confirmed a ticking I²C clock over SSH. Sampled [all 29 ADC channels](software.md#analog-input-measurements) on the bridge. Five tracked the CPU voltage request. The physical rail and supercapacitor connections remain unverified.
- **[Maintenance controls](api.md)** — Added bridge and Zigbee2MQTT restarts and signed firmware installation across HTTPS, MQTT and Home Assistant. Discovery checks every six hours and reports versions and progress. Offline tests covered permissions, retained replay, compatible release selection, busy transfers, schedule isolation and the dashboard in both languages and themes. ARM64 Mosquitto checks verified command delivery. On signed v1.2.2-beta.9, the external broker advertised 13 components including the update entity and both buttons. Verified HTTPS permission checks and a live MQTT restart of Zigbee2MQTT with 59 pairings intact.
- **[MQTT settings](api.md)** — Added one friendly name for MQTT and Home Assistant, optional entity ID updates and independent Zigbee2MQTT and SolioBridge connection indicators. Isolated ARM64 Mosquitto checks verified discovery updates, stable identity, command routing and cleanup after a topic change. Chromium passed in English and German on desktop and mobile in both themes. On Bridge-MT V1.1, signed v1.2.2-beta.8 preserved the MQTT topic and 59 pairings. Both clients reconnected, Zigbee reports resumed after one startup retry and the external broker retained a matching friendly name and ten discovery components.
- **[Bridge integrations](api.md)** — Restricted the local HTTPS API to bridge health, system details, update schedules, panel settings and restart. Added independent MQTT publishing, Home Assistant discovery and panel control switches. On Bridge-MT V1.1, signed v1.2.2-beta.6 passed Ethernet checks for panel changes, restart, token persistence, revocation and rejection of Zigbee routes. ARM64 simulation verified MQTT messages with Mosquitto. Chromium passed both languages and themes on desktop and mobile.
- **[Installer and system default](../linux/recovery.md#development-firmware)** — Updated the pinned public image, full system and dependency inventories to Zigbee2MQTT 2.15.0 with zigbee-herdsman 11.4.3. Windows and Linux x64 accepted signed v1.2.2 betas 2 through 4 and rejected a test key. The Windows offline build and archive checks passed. ARM64 QEMU verified the updated system and service archive.
- **[Physical Zigbee update](../linux/recovery.md#development-firmware)** — Installed the signed v1.2.2-beta.2 verifier over the LAN. The separate beta.3 service archive updated Zigbee2MQTT to 2.15.0 and zigbee-herdsman to 11.4.3. After another software restart, the system build, MG24 firmware, network identity and 59 pairings were unchanged. Zigbee2MQTT resumed MQTT publishing.
- **Zigbee service updates** — The signed service archive carries Zigbee2MQTT, zigbee-herdsman and the matching network startup guard. Offline tests covered both installed loaders and a test-signed 2.15.0 and 11.4.3 archive. ARM64 QEMU verified the read-only mount and rollback with the bundled versions. MG24 firmware stays separate.
- **Dashboard updates** — Moved service updates and scheduling to the Zigbee2MQTT page. Added transfer progress, separate download selections and a notice for upstream releases awaiting a signed package. Offline Chromium checks covered English and German, both themes, desktop and mobile, keyboard operation and retry after interruption.

# SolioBridge roadmap for Bridge-MT V1.1

Keep Zigbee pairing and device management in Zigbee2MQTT. See the [hardware test record](usb-flash.md#firmware-readiness-check) for completed checks.

## 1.0.0 and remaining hardware tests

The [1.0.0 release notes](release-1.0.0.md) describe the supported board and distribution. The [test record](usb-flash.md#firmware-readiness-check) covers installation, personalized upgrades and recovery. Use an isolated test network and a spare bridge with verified backups for disruptive tests. A [disk backup](software.md#what-is-backed-up) does not capture the separate MG24 coordinator. Factory p7 replacement, p8 cache removal and optional Matter commissioning remain separate projects.

| Priority | Feature and evidence | Remaining verification |
| --- | --- | --- |
| 1 | [Startup and network reliability](../linux/network.md#opt-in-physical-checks). Twelve wired redirects and twelve pinned sign-in loads per HTTPS port passed after the upgrade. Simulated static boot, conflicts, delayed scans and DHCP recovery passed. | Reproduce the intermittent login and Wi-Fi failures on hardware. Cold-boot with both links static, introduce an address conflict and check both apps after a router restart. |
| 2 | [Zigbee backup and restore](../linux/README.md#backup-and-restore). The paired switch remained listed through a physical p6 upgrade and encrypted restore on the same MG24. An offline round trip restored four native files byte for byte. | Confirm a fresh `single` action reaches MQTT without re-pairing the button. |
| 3 | [WPA3 Wi-Fi](../linux/network.md#wi-fi). The physical RAM trial listed both WPA2 and WPA3 for a mixed network. ARM64 supplicant configuration checks passed for SAE with protected management frames. | Confirm negotiated WPA3 on a mixed network, then test a WPA3-only router and automatic reconnection after reboot with Ethernet unplugged. |
| 4 | [BTHome sensors](../linux/sensors.md). Synthetic plain, encrypted, wrong-key and replay tests plus loopback MQTT passed. | Compare dashboard and MQTT readings and units after reboot with physical sensors. Check bindkeys stay out of logs, exports and MQTT. |
| 5 | [p8 cache cleanup](../linux/recovery.md#downloaded-ota-cache-on-p8). Controlled removal and preservation checks passed on synthetic ext4. | Verify a fresh unmounted snapshot on a spare unit. Preserve the UUID, `/bridgemax/`, `/tee/fs/` and factory Zigbee records. Check settings, factory MACs and pairings after a cold boot. |
| 6 | [Recovery replacement](../linux/recovery.md#standalone-recovery-candidate). Independent and synthetic p7 boots passed virtual upgrade and rollback tests. | Keep factory p7 intact. Demonstrate independent physical boot, factory identity access and full recovery including original p7 bytes from the same unit's archive. Repeat after replacement. |
| 7 | [Local hostname](../linux/network.md#local-name). Wired mDNS resolved `soliobridge.local` on V1.1. Simulated collisions and shared login passed. | Check resolution on Wi-Fi, rename, reboot and check HTTPS identity. Test two bridges with the same default name. |
| 8 | [Diagnostic download](../linux/README.md#backup-and-restore). Tests reject anonymous requests and omit seeded credentials, device IDs and addresses from the report. | Compare build details, recent event categories and service status against a running bridge. |
| 9 | [Administrator password](../linux/README.md#first-password). Browser tests covered current-password verification, session revocation and restart. | Reboot the bridge, verify only the new password works on both apps and compare settings and pairings. |
| 10 | [Network details](../linux/network.md). Browser fixtures show link state, MAC, IPv4 and IPv6 per interface. | Compare with live interfaces across disconnects, reconnects and IPv4-only operation. |
| 11 | [Clock and time zone](../linux/network.md#clock). Simulated synchronization and daylight-saving transitions passed. | Compare timestamps after an offline boot, network recovery and an actual NTP synchronization. |
| 12 | [GitHub Releases](../linux/recovery.md#signed-github-updates). Version 1.0.0 pins an Ed25519 public key. An interrupted upgrade on a full-size disk copy recovered byte for byte from the latest archive. | Verify discovery of the next signed stable version from a 1.0.0 installation. Physical power loss during a write remains untested. |
| 13 | [Speaker volume and mute](../linux/README.md#light-button-and-speaker). Simulated controls retain visual setup and reset cues and cap output at the tested level. | Check startup, notification sounds, each limit, mute and persistence on the physical panel. |
| 14 | English and German. Chromium checked sign-in, setup, dashboard controls and language changes on mobile and desktop. | Review errors and recovery instructions on both screen sizes on the installed build. |
| 15 | [Local Matter bridge](../linux/sensors.md#local-matter-bridge). Simulated commissioning, switch control and reports passed before and after restart. | Verify real Zigbee and BTHome endpoints with a controller on both interfaces, including commissioning and reboot without re-pairing. |

### Matter feasibility test

The optional implementation uses matter.js directly with up to 16 selected endpoints. Zigbee2MQTT retains exclusive access to the MG24. The following measurements compare the larger [Matterbridge](https://github.com/Luligu/matterbridge) runtime, its [Zigbee2MQTT plugin](https://github.com/Luligu/matterbridge-zigbee2mqtt) and its [MQTT plugin](https://github.com/Luligu/matterbridge-mqtt).

**Virtual baseline.** On x86-64 Linux under WSL2 with Node.js 24.24.0, Matterbridge 3.11.9 and plugins `matterbridge-zigbee2mqtt` 3.4.0 and `matterbridge-mqtt` 1.0.3 used 139.9 MiB of unpacked files or 21.9 MiB as a standalone XZ SquashFS with 128 KiB blocks. Both figures exclude Node.js and writable data.

With the frontend enabled, an isolated Mosquitto 2.0.18 broker and ten simulated Zigbee switches advertised through retained MQTT messages, the Matterbridge process peaked at 329.0 MiB RSS and used 202.8 MiB after 45 seconds. With `--max-old-space-size=160 --max-semi-space-size=2 --optimize-for-size`, it peaked at 206.2 MiB and used 200.6 MiB after 45 seconds.

**256 simulated switches.** The same optimized settings exhausted the JavaScript heap after 192–193 switch endpoints. The table shows Matterbridge process memory with the test broker set to `max_inflight_messages 512`. The tuned runs varied only `--max-old-space-size` from the ten-switch flags.

| Node.js settings | Switch endpoints ready | Peak RSS | RSS at 60 s |
| --- | ---: | ---: | ---: |
| Default | 256 | 524.8 MiB | 327.0 MiB |
| Tuned, 224 MiB old space | 256 | 315.8 MiB | 303.0 MiB |
| Tuned, 256 MiB old space | 256 | 317.9 MiB | 305.3 MiB |

With the default broker limits, 118 of 256 initial state requests hit MQTT quotas in both the default and tuned 256 MiB runs. With the higher limit, the broker acknowledged all 256 requests in each completed run. The simulation excluded device replies, live Zigbee2MQTT and Matter controller pairing. Check these limits with the bundled broker and verify clean shutdown. The MQTT plugin reported a closed broadcast channel during shutdown.

The personalized p6 image including matter.js measured 50,647,040 bytes. It passed the [virtual boot check](usb-flash.md#offline-verification-of-the-windows-firmware-builder) and booted on [Bridge-MT V1.1](software.md) with Matter inactive. Measure free p8 space and peak RAM use with Matter, Zigbee2MQTT and Mosquitto running together. Check IPv6 and mDNS discovery on both interfaces and confirm Zigbee messages still arrive during Matter commissioning. Active Matter resource use and interoperability remain unverified on hardware.

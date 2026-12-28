# SolioBridge roadmap for Bridge-MT V1.1

Work in priority order. See the [hardware test record](usb-flash.md#firmware-readiness-check) for completed checks.

| Priority | Work | How to verify |
| --- | --- | --- |
| 1 | Startup and network reliability | Investigate the intermittent login and Wi-Fi navigation failures. Cold-boot with [static addresses](../linux/README.md#ipv4-settings) on both interfaces, test an address conflict and verify that both web apps recover after a router restart. |
| 2 | Zigbee backup and restore | Back up a paired test network and restore it on the same test coordinator. Confirm a fresh `single` action reaches MQTT without re-pairing the button. |
| 3 | [Physical factory reset](../linux/README.md#physical-factory-reset) | Test cancellation, confirmation and interrupted cleanup. Verify that old credentials fail, first-password setup works and an eligible factory network starts without Zigbee2MQTT onboarding. |
| 4 | [Desktop installer and recovery](../firmware/README.md#desktop-installer) | Install on a spare stock bridge, verify that an upgrade preserves settings and device identity, then restore its own SONOFF archive and check the factory web console. |
| 5 | [WPA3-only Wi-Fi](../linux/README.md#wi-fi-and-bluetooth) | Connect through the dashboard and verify automatic reconnection after reboot with Ethernet unplugged. |
| 6 | [Bluetooth LE sensors](software.md#wi-fi-and-bluetooth) | Decode BTHome advertisements and compare the displayed values and units with a physical sensor. |
| 7 | Delete unused SONOFF files from [p8](usb-flash.md#partition-8) | Verify a fresh p8 snapshot. Remove only files confirmed unused. Preserve the ext4 UUID, `/bridgemax/`, `/tee/fs/` and [factory Zigbee records](software.md#serial-compatibility). After a cold boot, verify settings, factory MACs and paired devices. |
| 8 | Replace the SONOFF recovery filesystem on p7 | Before erasing p7, demonstrate that SolioBridge recovery can boot independently, upgrade p6 and restore the full stock system from the bridge’s own archive. Repeat the upgrade and restore tests with the replacement installed. |

Use a spare bridge with verified backups for destructive tests. A [disk backup](software.md#what-is-backed-up) does not capture the separate MG24 coordinator.

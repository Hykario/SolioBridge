# SolioBridge documentation

These guides cover the **SONOFF Bridge Max Turbo (Bridge-MT V1.1)** running stock firmware V1.1.0, SDK 197. Check the [board and storage layout](usb-flash.md#live-storage-inspection) before installing. Keep disk images, credentials, diagnostic logs and recovery archives private.

| Task | Guide |
| --- | --- |
| Install or upgrade | [Desktop installer](../firmware/README.md#desktop-installer) · [Manual installation and upgrade](usb-flash.md#updating-p6-with-a-personalized-ethernet-build) |
| Operate the bridge | [First password](../linux/README.md#first-password) · [Wi-Fi and Bluetooth](../linux/README.md#wi-fi-and-bluetooth) · [Static IP and DHCP](../linux/README.md#ipv4-settings) · [Zigbee coordinator](software.md#serial-compatibility) · [Light and sound](../linux/README.md#light-button-and-speaker) · [Factory reset](../linux/README.md#physical-factory-reset) |
| Check or recover | [Physical tests](usb-flash.md#firmware-readiness-check) · [Backup coverage](software.md#what-is-backed-up) · [Restore SONOFF in the app](../firmware/README.md#restore-sonoff) · [Recovery CLI](../linux/README.md#write-or-restore-p6) |
| Identify hardware | [UART wiring](#shield-side) · [Component side](#component-side) · [Specifications and radios](software.md) · [Partition map](usb-flash.md#live-storage-inspection) |
| Understand updates | [Stock firmware packages](software.md#stock-firmware-updates) · [Boot authentication](usb-flash.md#secure-boot-status) · [Kernel constraints](usb-flash.md#replacing-the-kernel-on-p5) |
| Develop | [Offline tests](../tests/README.md) · [Component sources](components.md) · [Linux lab](../linux/README.md) · [Roadmap](roadmap.md) |

## Shield side

With the Ethernet socket on the left and the blue capacitor below it, find the three gold UART pads just to the right of the metal shield. Leave the shield in place. **Disconnect both devices from power before soldering.** Check that the CH340 uses 3.3 V logic in both directions. Use a level shifter if needed.

[![Bridge-MT V1.1 solder points from top to bottom. Connect GND to CH340 GND, RX1 to TXD and TX1 to RXD for installation and recovery.](hardware/uart-wiring.png)](hardware/uart-wiring.png)

The [SONOFF board photos](https://fccid.io/2APN5-BRIDGEMT/Internal-Photos/Internal-Photos-9818961) show the actual solder points. The CH340 side is schematic. Match the printed labels on your adapter.

| Pad, top to bottom | [Installer and recovery](usb-flash.md#confirmed-u-boot-console-access) | Listen only |
| --- | --- | --- |
| GND | CH340 GND | CH340 GND |
| RX1 | CH340 TXD | Leave open |
| TX1 | CH340 RXD | CH340 RXD |

**Power the board through USB-C. Leave the CH340 supply pins and FLASH jumper disconnected.**

### CH340 listening test

TX1 measured 3.3 V and carried boot messages at 115200 baud, 8N1 with no flow control. For passive listening only, leave RX1 and CH340 TXD disconnected as shown in the [full board photo with the shield removed](hardware/unshielded-pins.png). The [desktop installer](../firmware/README.md#solder-the-uart-wires) needs all three wires.

### Other shield-side markings

| Marking | Meaning |
| --- | --- |
| BLE_RX / BLE_TX | Bluetooth serial labels. Continuity to the opposite side is unverified. |
| DM / DP, VBUS / GND | [USB data, power and ground](usb-flash.md#confirmed-usb-c-update-mode). |
| 3V3 / 1V8 | Supply rails. Check serial logic levels separately. |
| CPU / CORE / DDR, VRTC, VDD / GND | Processor, memory, clock and supply test points. Exact voltages unverified. |
| TMS / TCK | Debug signals. Target unknown. |
| SPK + / − | Speaker connector polarity. |
| FLASH | Measured 0 Ω to [component-side pad B](usb-flash.md#flash-pad-measurements). |

## Component side

Keep Ethernet on the left with USB-C below it. The serial labels alone do not identify which device drives each line.

| Location | Pad order | Evidence |
| --- | --- | --- |
| Above MG24, upper right | Left RX, right TX | Possible coordinator connection. [Linux ttyS8](software.md#serial-compatibility) works, but these pads remain unverified. |
| Above lower-right chip | Top TX, bottom RX | Possible Bluetooth connection. |
| Near Ethernet | SCK, SDO | Clock and data-out labels. Bus and target unknown. |
| Below SDO | FLASH | [Empty switch footprint and measurements](usb-flash.md#flash-pad-measurements). |

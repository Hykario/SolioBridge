# Bridge-MT V1.1 board reference

[Install SolioBridge](install.md) · [Restore SONOFF](restore.md#restore-sonoff) · [Hardware specifications](software.md) · [All guides](README.md)

## Shield side

With the Ethernet socket on the left and the blue capacitor below it, find the three gold UART pads just to the right of the metal shield. Leave the shield in place. **Disconnect both devices from power before soldering.** Check that the CH340 uses 3.3 V logic in both directions. Use a level shifter if needed.

[![Bridge-MT V1.1 solder points from top to bottom. Connect GND to CH340 GND, RX1 to TXD and TX1 to RXD for installation and recovery.](hardware/uart-wiring.svg)](hardware/uart-wiring.svg)

The diagram shows the board orientation and signal directions. Match the printed labels on your adapter because its pin order can vary. The [SONOFF board photos](https://fccid.io/2APN5-BRIDGEMT/Internal-Photos/Internal-Photos-9818961) show the actual solder points.

| Pad, top to bottom | [Installer and recovery](usb-flash.md#confirmed-u-boot-console-access) | Listen only |
| --- | --- | --- |
| GND | CH340 GND | CH340 GND |
| RX1 | CH340 TXD | Leave open |
| TX1 | CH340 RXD | CH340 RXD |

**Power the board through USB-C. Leave the CH340 supply pins and FLASH jumper disconnected.**

### CH340 listening test

TX1 measured 3.3 V and carried boot messages at 115200 baud, 8N1 with no flow control. For passive listening, connect only GND and TX1 as shown in the table above. Leave RX1 and CH340 TXD disconnected. The [desktop installer](install.md#2-solder-three-wires) needs all three wires.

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

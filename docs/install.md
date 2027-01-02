# Install SolioBridge

Use this guide for a **SONOFF Bridge Max Turbo (Bridge-MT)** running original SONOFF firmware. The installer checks the [boot process, storage and radio files](usb-flash.md#firmware-readiness-check). Board V1.1 with V1.1.0 was tested on hardware. V1.2.0 and V1.3.0 were tested offline. Check the board markings against the wiring guide before soldering.

Already using SolioBridge v1.2.0 or later? Use the [dashboard to update the system or Zigbee2MQTT](../linux/recovery.md#dashboard-updates) over Ethernet or Wi-Fi. Choose a signed package from GitHub or upload a signed local `.sbu` file.

## Before you start

- **Windows x64 or Linux x64** with 3 GiB free on each drive used by Documents and local app data.
- **Ethernet** to a trusted router with DHCP, plus stable USB-C power.
- **CH340 USB-to-UART adapter** with 3.3 V logic in both directions, three wires and a soldering iron.

Check whether a cloud service syncs `Documents/SolioBridge`. The installer saves private backups and keys there. **Disk backups exclude the Zigbee radio.** [Check coverage](software.md#what-is-backed-up) if you have paired devices.

## 1. Download and check the installer

From the same [release](https://github.com/Hykario/SolioBridge/releases), save **SolioBridge-vX.Y.Z.sbu**, **SHA256SUMS** and one installer. Use a release that lists the signed package. Keep the `.sbu` intact.

For development builds, use the updated Windows or Linux x64 installer and select a signed, numbered beta or RC such as `SolioBridge-v1.2.2-beta.4.sbu`. Check the displayed version before starting. If an older installer rejects a new package, use the installer built for that firmware. A renamed file retains its signed version.

| Computer | Download | How to start |
| --- | --- | --- |
| Windows x64 | `SolioBridge-Installer.exe` | Open the EXE. |
| Linux x64 | `SolioBridge-Installer-linux-x64.tar.gz` | Extract and run `./SolioBridge-Installer` in a graphical session with X11 or XWayland and a desktop file portal. |

Compare the SHA-256 of both downloads with their entries in `SHA256SUMS`. Use `Get-FileHash -Algorithm SHA256 <file>` on Windows or `sha256sum <file>` on Linux. Stop if either differs. The remaining steps work offline.

Put the `.sbu` beside the extracted installer or choose it manually when you open the installer. On Linux, allow your user to access the CH340 serial device (often through the **dialout** group). Sign out and back in after a group change. Use your regular account for installation.

## 2. Solder three wires

**Unplug the bridge and adapter first.** Peel back each glued-on foot on the bottom of the bridge and remove the screw underneath. Open the case and leave the shield in place.

Orient the board with Ethernet on the left and the blue capacitor below it.

[![Bridge-MT V1.1 wiring. From top to bottom, solder GND to CH340 GND, RX1 to TXD and TX1 to RXD.](hardware/uart-wiring.svg)](hardware/uart-wiring.svg)

From top to bottom, connect **GND to GND**, **RX1 to TXD** and **TX1 to RXD**. Match the [labels](hardware.md#shield-side) on your CH340.

**Leave all supply pins and FLASH disconnected.** Connect USB-C only when prompted.

## 3. Run the installer

1. Connect Ethernet to the bridge. Plug the CH340 into the PC. Close other serial tools.
2. Open the installer and check the detected firmware version. Use **Choose package** or **Change package** to select a different `.sbu`. Select the CH340 port and confirm replacement of partition 6. Select **Install SolioBridge**.
3. At **Connect USB-C power**, plug in the bridge. **Keep all cables connected through verification and reboot.**
4. At **Test in RAM**, leave the dashboard closed. The installer generates a temporary password, tests both web apps and MQTT, then signs out and restarts the bridge automatically. No button press is needed.

The installer verifies two backups and tests recovery before writing. Wait for **SolioBridge is installed**. If it stops, **keep power connected** and [check the message](restore.md).

## 4. Save your backup and sign in

1. Select **Open backups**. The folder name ends in the original SONOFF version, for example `_SONOFF-V1.2.0`. Copy the **entire folder** to separate private storage for recovery.
2. Select **Open dashboard**. Compare the browser certificate’s SHA-256 fingerprint with **Certificate SHA-256** in the installer. **Stop if they differ.**
3. Select **Start setup**. When the light flashes blue, tap the bridge button **within 60 seconds** to approve your browser.
4. Within five minutes, enter a **15–128 character** password twice. Select **Save and sign in**.

On **Overview**, check that **Zigbee2MQTT** shows **Running** and **MQTT broker** shows **Online**. Select **Open Zigbee2MQTT → Devices**. SolioBridge copies the original SONOFF device database and resumes the network on the same coordinator. Leave joining closed and check for a fresh sensor reading or button press before pairing anything again. Device names and automations from the SONOFF app are separate from the database.

## 5. Disconnect the adapter

Only after the installer shows **SolioBridge is installed**, unplug USB-C power and unplug the CH340 from the PC. Remove the three wires and close the case. Reconnect Ethernet and USB-C power. Open [soliobridge.local](https://soliobridge.local/) or find the bridge on your router and use `https://<bridge-ip>/`. Check the certificate fingerprint again before signing in.

Use **Backup & restore** to [save and restore gateway settings and Zigbee devices](../linux/README.md#backup-and-restore). If you forget your password, a [physical factory reset](../linux/README.md#physical-factory-reset) clears settings and keeps SolioBridge installed. Keep the adapter and the full private backup for [emergency recovery or returning to SONOFF](restore.md).

[Set up Wi-Fi](../linux/README.md#wi-fi-and-bluetooth) · [Optional SSH access](../linux/README.md#ssh-access) · [Troubleshooting](restore.md) · [All guides](README.md)

# Install SolioBridge on Windows

Use this guide for a **SONOFF Bridge Max Turbo (Bridge-MT)** running original SONOFF firmware. The installer checks the [boot process, storage and radio files](usb-flash.md#firmware-readiness-check). Board V1.1 with V1.1.0 was tested on hardware. V1.2.0 and V1.3.0 were tested offline. Check the board markings against the wiring guide before soldering.

Already using SolioBridge? [Upgrade](../linux/recovery.md#signed-github-updates) or [restore SONOFF](restore.md#restore-sonoff).

## Before you start

- **Windows x64 PC** with 3 GiB free on each drive used by Documents and local app data.
- **Ethernet** to a trusted router with DHCP, plus stable USB-C power.
- **CH340 USB-to-UART adapter** with 3.3 V logic in both directions, three wires and a soldering iron.

Check whether OneDrive syncs `Documents\SolioBridge`. The installer saves private backups and keys there. **Disk backups exclude the Zigbee radio.** [Check coverage](software.md#what-is-backed-up) if you have paired devices.

## 1. Download and check the installer

Save [SolioBridge-Installer.exe](https://github.com/Hykario/SolioBridge/releases/download/v1.0.1/SolioBridge-Installer.exe) and [SHA256SUMS](https://github.com/Hykario/SolioBridge/releases/download/v1.0.1/SHA256SUMS) from [release 1.0.1](https://github.com/Hykario/SolioBridge/releases/tag/v1.0.1) together. In that folder, open PowerShell and run both lines.

```powershell
$hash = (Get-FileHash .\SolioBridge-Installer.exe -Algorithm SHA256).Hash
(Get-Content .\SHA256SUMS) -contains "$hash  SolioBridge-Installer.exe"
```

Continue only if you see **True**. The remaining steps work offline.

## 2. Solder three wires

**Unplug the bridge and adapter first.** Open the case. Leave the shield in place. Orient the board with Ethernet on the left and the blue capacitor below it.

[![Bridge-MT V1.1 wiring. From top to bottom, solder GND to CH340 GND, RX1 to TXD and TX1 to RXD.](hardware/uart-wiring.svg)](hardware/uart-wiring.svg)

From top to bottom, connect **GND to GND**, **RX1 to TXD** and **TX1 to RXD**. Match the [labels](hardware.md#shield-side) on your CH340.

**Leave all supply pins and FLASH disconnected.** Connect USB-C only when prompted.

## 3. Run the installer

1. Connect Ethernet to the bridge. Plug the CH340 into the PC. Close other serial tools.
2. Open the installer, select the CH340 port and confirm replacement of partition 6. Select **Install SolioBridge**.
3. At **Connect USB-C power**, plug in the bridge. **Keep all cables connected through verification and reboot.**
4. At **Test in RAM**, leave the dashboard closed. Select **Ready to tap**. When the light flashes blue, tap the bridge button once for less than a second. Missed it? Select **Try another 60 seconds**.

The installer verifies two backups and tests recovery before writing. Wait for **SolioBridge is installed**. If it stops, **keep power connected** and [check the message](restore.md).

## 4. Save your backup and sign in

1. Select **Open backups**. The folder name ends in the original SONOFF version, for example `_SONOFF-V1.2.0`. Copy the **entire folder** to separate private storage for recovery.
2. Select **Open dashboard**. Compare the browser certificate’s SHA-256 fingerprint with **Certificate SHA-256** in the installer. **Stop if they differ.**
3. Select **Start setup**. When the light flashes blue, tap the bridge button **again within 60 seconds** to approve your browser.
4. Within five minutes, enter a **15–128 character** password twice. Select **Save and sign in**.

Check **Overview** for **Running** and **Mosquitto Online**. Select **Open Zigbee2MQTT** to manage devices.

[Set up Wi-Fi](../linux/README.md#wi-fi-and-bluetooth) · [Troubleshooting](restore.md) · [All guides](README.md)

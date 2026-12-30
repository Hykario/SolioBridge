# Installer help and SONOFF recovery

**If the installer says “Write not verified”, keep power, Ethernet and the CH340 connected.** Keep the entire folder from the latest attempted write. Never retry as a fresh installation. Select **Recovery guide** and follow the [interrupted write procedure](../linux/README.md#write-or-restore-p6). Only cycle power when prompted.

## If installation stops

| What you see | What to do |
| --- | --- |
| **No CH340 found** | Reconnect the adapter, close other serial tools and select **Refresh**. Check the [wiring](install.md#2-solder-three-wires) with power disconnected. |
| **Unrecognized SONOFF radio drivers or firmware** | Keep the stock images. The files on this bridge do not match a complete [verified radio set](usb-flash.md#updating-p6-with-a-personalized-ethernet-build). No write began. |
| **Choose another backup** during recovery | The installer could not attribute all extra changes on partition 6 to a larger SolioBridge image for this bridge. Keep power connected. Select **Change folder** and choose the folder from the latest attempted write. If that also fails, cancel and keep all backups. |
| **Stopped before writing** or **Cancelled before writing** | Keep the run folder, including any staging folder shown. No write began. Close other setup windows and power-cycle to return to the existing system. A new installer session starts from the beginning. |
| **Read-only recovery boot verified** was the last completed check | Keep the CH340 attached. Close other serial tools and check the [maintenance console requirements](usb-flash.md#physical-tests-on-stock-v110-sdk-build-197). |
| **Disk verified, startup incomplete** | Check Ethernet and [find the bridge’s current IP address](software.md#checking-a-live-boot) on your router. **Do not repeat the write.** |
| Zigbee2MQTT reports **Configuration error** or **Restart limit** | [Check storage and the Activity log](../linux/README.md#storage-and-zigbee2mqtt). Keep the original installer archive and restore a matching Zigbee backup. Avoid generating new network keys. |

**Live activity** shows the current operation. During writing and readback you may see only elapsed time. Network checks share a countdown. During recovery, you have ten minutes to choose another backup if prompted. Cancellation waits for a safe point before writing.

For help, share the current operation and the last checks from **Recent activity**, newest first. Keep paths, logs, backups and keys private.

## Restore SONOFF

Restoring replaces SolioBridge and current settings with this bridge’s original disk contents. The MG24 Zigbee radio keeps its own state. To keep SolioBridge and recover paired devices, use [dashboard backup and restore](../linux/README.md#backup-and-restore).

### Find the right backup

Choose a complete backup from **this bridge**. Prefer the latest folder, especially after an interrupted write. Allow **362 MiB free** on the drive and make sure the folder is writable. The chosen backup determines which SONOFF settings return.

The desktop installer can use an older backup after a larger SolioBridge update. If the original range is too short, it reads partition 6 over encrypted Ethernet into PC memory. It checks the installed SquashFS size and padding, SolioBridge files, data volume identity and every byte after the larger image. It rechecks the live partition before writing. After confirmation the installer restores the original SONOFF bytes through the end of the larger image and verifies all 480 MiB. It never fills the extra space with zeros.

Keep the latest archive even if you choose an earlier one. An interrupted write can make the installed filesystem unreadable. In that case, or when using the command-line tools, use the archive covering the entire attempted write.

- **Desktop installer** — Look in `Documents/SolioBridge/backups_YYYY-MM-DD_HH-MM-SS_SONOFF-V1.2.0` (example) for `stock` and `release`. If you moved Documents, check the previous location too. **Open backups** or **Copy path** on the result screen locates the run.
- **Manual build** — Select the private archive containing `first.img`, `second.img`, `SHA256SUMS`, `release/` and `transport/`.

New backups include `stock-version.txt` alongside each pair of disk images. It records the original firmware and disk SHA-256. The label is `unknown` if the version could not be read unambiguously. Renaming a folder or losing this label does not affect verification. Two backups with the same version can contain different settings.

### Check and restore

You only need this bridge’s complete private backup for recovery. The `.sbu` is for installation.

1. Use the [verified desktop installer](install.md#1-download-and-check-the-installer), [three UART wires](install.md#2-solder-three-wires) and wired Ethernet with DHCP. Select **Restore SONOFF** and the CH340 port.
2. Verify the selected backup, even if the installer found it automatically. Use **Change folder** or **Choose folder** to select another location.
3. **Start SONOFF restore** confirms replacement of the system and settings. Power-cycle USB-C at the prompt. The installer saves the current data and checks recovery, then writes automatically. You can cancel before writing starts.
4. Keep all cables connected through verification and reboot. If interrupted, preserve every snapshot, especially the first.
5. At **SONOFF restored**, keep the private backup folder. Select **Open SONOFF console** and check that it loads. If the address changed, find the bridge on your router.

### SolioBridge backup files

The installer saves the full unencrypted data snapshot in `p8-*/data.img` under the selected release. When SolioBridge data exists, it also downloads **soliobridge-backup.json** beside that image. It reads the saved gateway settings and Zigbee2MQTT files with partition 8 mounted read-only and journal replay disabled. It cannot refresh the coordinator backup while the gateway is offline. For a fresh coordinator capture, use the dashboard before starting recovery.

Use **Backup & restore → Restore file** in SolioBridge to import the encrypted JSON. Keep the selected private release with it. Import requires that release’s HTTPS key and a matching coordinator for Zigbee data. A fresh installation generates a new key. SONOFF cannot import this file. If export or verification fails, the installer stops before writing. Keep the raw snapshot and the latest private archive for [manual recovery](../linux/README.md#write-or-restore-p6).

**After reinstalling on the same bridge**, leave the original JSON in its `p8-*` folder and keep both complete archives. From the repository root with Node.js 24, run the [offline conversion tool](../linux/prepare-import.cjs) with the old JSON, the new installation’s `release` folder and an unused output path.

```powershell
node linux/prepare-import.cjs "OLD\release\p8-EXAMPLE\soliobridge-backup.json" "NEW\release" "soliobridge-import.json"
```

The tool checks the data volume and factory addresses, then encrypts a copy for the new installation. Import that copy in the dashboard. The coordinator and network must still match. If SONOFF changed the Zigbee network, stop and check the coordinator before importing.

[What recovery verifies](../linux/README.md#write-or-restore-p6) · [Backup coverage](software.md#what-is-backed-up) · [All guides](README.md)

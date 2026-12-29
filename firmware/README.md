# Bridge-MT V1.1 firmware

The [base image](root.squashfs) is the exact read-only ARM64 Alpine root that booted on a physical **SONOFF Bridge-MT V1.1, V1.1.0, SDK 197**. It uses SONOFF's signed Linux 6.1.111-rt42 kernel and drivers. Installation replaces the beginning of partition 6. The installed Ethernet system stores application data under its own directory on the existing ext4 partition 8. The bootloader, kernel, recovery filesystem and coordinator firmware remain in place.

| Artifact | Purpose |
| --- | --- |
| [root.squashfs](root.squashfs) and [SHA256SUMS](SHA256SUMS) | Tested build `bridge-mt-c405809beee0`, 42,291,200 bytes. Serves wired health status on port 8082. Also supplies the RAM helper for encrypted transfers. |
| [Desktop installer](../installer/src/job.rs) | Builds a private image on Windows, saves both backups in Documents, tests in RAM and verifies the disk and startup after installation or recovery. |
| [Manual image preparation](prepare.sh) and [command-line installer](../linux/bridge_flash.py) | Prepare and install a private image from the command line, including [upgrades](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) that retain the existing HTTPS identity. Manual builds stay in `dev/local-backups/`. |

**Never submit these files to the SONOFF web updater, copy them to the USB update device or write them over the whole disk.** The installed Ethernet image contains a per-device TLS private key. Never share that image or a stock backup.

## Desktop installer

Use **SolioBridge-Installer.exe** for a first install on unmodified SONOFF Bridge-MT V1.1, stock 1.1.0, SDK 197, or for [stock recovery](#restore-sonoff). To upgrade an existing SolioBridge installation, follow the [manual upgrade procedure](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) with its current archive.

Build the installer [from source](#run-or-package-the-installer) or use a published installer and its matching `SHA256SUMS` from the same [release](https://github.com/Hykario/SolioBridge/releases). If no installer is listed, use the source instructions. Before launching, compare the entry with `Get-FileHash .\SolioBridge-Installer.exe -Algorithm SHA256` in PowerShell.

Select **Licenses** on the first screen for offline notices. The [source guide](../licensing/README.md) explains how to obtain SolioBridge and the matching third-party code.

The **Windows x64 EXE** includes the firmware builder, base image, [Wi-Fi programs and voice prompts](../docs/components.md#desktop-installer-assets). It reads the matching radio drivers and firmware from this bridge’s verified stock backup and generates a unique HTTPS identity locally. Installation and recovery need a wired local network with DHCP. Both work without Internet access, WSL, Python or separate build tools, even on first use.

### Solder the UART wires

Use a CH340 USB-to-UART adapter with **3.3 V logic** in both directions. **Unplug the bridge and the adapter before soldering.**

Leave the metal shield in place. Turn the board so the Ethernet socket is on the left with the blue capacitor below it. Solder one wire to each of the [three gold pads on the right edge](../docs/README.md#shield-side). From top to bottom, connect **GND to GND**, **RX1 to TXD** and **TX1 to RXD**. Follow the printed labels on the adapter because its pin order can vary.

[![Bridge-MT V1.1 shield side and enlarged UART pads. CH340 TXD sends to RX1, TX1 sends to CH340 RXD, and both share GND.](../docs/hardware/uart-wiring.svg)](../docs/hardware/uart-wiring.svg)

Leave all adapter supply pins and the FLASH jumper disconnected. **Power the bridge through USB-C only when prompted.**

### Install SolioBridge

**Check your Documents location before installing.** The app uses the current Windows Documents folder, including moved, localized and OneDrive locations. If it syncs, private disk images and keys may be uploaded. Allow **3 GiB free** for installation. If your local app data and Documents are on different drives, allow 3 GiB on each.

1. Connect Ethernet to a trusted network with DHCP. Plug the CH340 into the PC and close other serial tools.
2. Launch the installer. If several adapters appear, select the bridge’s CH340 serial port. Confirm the p6 replacement and choose **Install SolioBridge**. Connect USB-C power when prompted. Keep power connected while the installer handles subsequent boots.
3. The installer reads the disk twice, checks both captures, reads factory MACs and builds the private image. At **Test in RAM**, leave the dashboard closed. Click **Ready to tap** when you are beside the bridge. Once the light flashes blue, press and release the button once in less than a second. If you miss the 60-second window, select **Try another 60 seconds**. The installer reuses the image and backups. It tests both HTTPS services and MQTT with a temporary password, rehearses recovery and checks the live disk before writing p6.
4. After whole-disk verification and reboot, choose **Open dashboard**. Match the displayed certificate fingerprint and [create the permanent password](../linux/README.md#first-password). This requires a separate approval tap. Confirm Zigbee2MQTT is running.
5. Select **Open backups** to open this run’s folder. You can also select **Copy path** and paste it into the File Explorer address bar. Keep the entire installation folder on separate private storage, including `stock/`, `release/`, the recovery tools and any later snapshots. The desktop installer saves each completed backup in `Documents\SolioBridge\backups_YYYY-MM-DD_HH-MM-SS` before testing in RAM. If a build stops before the archive is ready, keep the staging folder shown on screen.

**Live activity** shows the current operation and how long it has been running. Network startup checks share a retry window, so the remaining time can keep counting down when the service being checked changes. Transfers show measured progress. During the partition 6 write and readback the bridge returns a single result, so the installer shows elapsed time. Keep power connected.

**Recent activity** lists completed checks newest first. Each time is measured from the start of the run. Scroll down in the list to see earlier checks, including after the run ends. For troubleshooting, share the last activity and the most recent completed checks. Keep the backup path, private files and console logs private.

The ready and retry prompts wait up to ten minutes. A different browser taking ownership, a changed identity or an unexpected storage mode stops the trial. If the installer reports **Stopped before writing**, keep the entire run folder. Close other setup windows, power-cycle to return to stock and start a fresh installation. An earlier stopped session cannot resume in a new installer process.

If the last completed check is **Read-only recovery boot verified**, keep the CH340 connected, close other serial tools and use a build with the [maintenance console check](../docs/usb-flash.md#physical-tests-on-stock-v110-sdk-build-197). The installer independently verifies the console and read-only mounts before preparing RAM. A failed check stops the installation.

**Cancellation** takes effect at a safe checkpoint before the write. If the installer cannot verify a write, keep power connected and preserve the latest attempted release. Never retry as a fresh installation. See [interrupted recovery](../linux/README.md#write-or-restore-p6).

### Restore SONOFF

**A confirmed restore replaces the current SolioBridge system and settings with this bridge’s original SONOFF disk contents.** It does not roll back the separate MG24 coordinator. Back up Zigbee2MQTT separately.

1. Connect the [same three UART wires](#solder-the-uart-wires) and wired LAN. Choose **Restore SONOFF**. The app looks in the current `Documents\SolioBridge` folder and preselects a single matching backup. With multiple backups, select the folder for the **latest attempted write** on this device. Use **Change folder** or **Choose folder** to browse to a backup elsewhere. Redirecting Documents does not move earlier runs automatically. For a manually prepared persistent build, select the private archive containing `first.img`, `second.img`, `SHA256SUMS`, `release/` and `transport/`. Only use trusted files from this bridge. Leave at least 362 MiB free in the writable archive.
2. Choose **Check recovery** and power-cycle USB-C at the prompt. The app verifies the archive, checks the data volume identity and saves current p8 under `p8-*/data.img` in the release archive. It verifies the untouched disk regions and rehearses each changed data extent. This stage leaves the device unchanged.
3. Cancel to keep SolioBridge, or choose **Erase SolioBridge and restore SONOFF** within ten minutes. The app rechecks the archive and device, restores changed p8 blocks and the replaced p6 prefix, then compares the full disk with the original SHA-256 before rebooting. Keep every snapshot if recovery is interrupted.
4. A successful result confirms the disk contents and authenticated kernel startup. Find the factory lease on the router and verify the SONOFF web console separately. The temporary maintenance address can differ.

### Run or package the installer

For an optional local Matter build, follow the [bundle and test procedure](../linux/sensors.md#build-and-verification) and set `SOLIO_MATTER_BUNDLE` before compiling the installer or running `prepare.sh`. Keep the dependency sources and notices with any distributed build.

Use stable Rust for `x86_64-pc-windows-gnu` with MinGW-w64 GCC, `windres` and `objdump` on PATH. Set `OPENSSL_DIR` to a matching static OpenSSL installation with PSK support. Without this variable, the build uses the locked OpenSSL source and needs Perl and Make.

From the repository root in PowerShell, run `.\installer\package.ps1`. The [packager](../installer/package.ps1) runs the Rust tests and checks the executable, icon resources and runtime dependencies. For distribution, use the locked vendored OpenSSL build with `OPENSSL_DIR` unset. Follow the [release procedure](../licensing/README.md#preparing-a-release) to include the matching sources and checksums.

Run the EXE with `--check` to verify the embedded firmware, bundled Wi-Fi tools and voice prompts, encrypted transfer support, write access and free space. Use `--verify-archive FOLDER` to verify a local private release. Both checks run offline, leave the serial port closed and return exit code zero on success. See the [offline tests](../tests/README.md) and [physical test record](../docs/usb-flash.md#firmware-readiness-check).

## Manual installation and upgrades

### Requirements

These tools are for the command-line procedure. Windows desktop installer users can skip this section.

- Match the [tested board, firmware and storage layout](../docs/usb-flash.md#firmware-readiness-check). Use stable USB-C power, a trusted wired network with DHCP and the [3.3 V CH340 UART connection](../docs/usb-flash.md#confirmed-u-boot-console-access). Keep the FLASH pads open.
- On the UART host, use Python 3.13 or newer with OpenSSL PSK support. The browser check also needs Node.js, Python Playwright and Chromium. Run the following in a Python virtual environment from the repository root.
- Build the private release as an ordinary user on Linux or WSL with Bash, Python 3.12+, OpenSSL and squashfs-tools with XZ. The packaging test used squashfs-tools 4.6.1. Allow about 1 GiB per backup archive plus 298 MiB per live p8 snapshot, temporary build space and an optional 480 MiB comparison image. The bundled base needs no SDK, npm install or QEMU.
- The private build downloads two [pinned packages](../linux/radio-pack.json) from [Alpine 3.23 main for ARM64](https://dl-cdn.alpinelinux.org/alpine/v3.23/main/aarch64/). For an offline build, put `hostapd-2.11-r4.apk` and `dnsmasq-2.91-r1.apk` in `dev/work/linux/` first. The builder checks SHA-256 on both cached and downloaded files.
- The [speech builder](../linux/panel-voice.py) uses the SLT English voice from CMU Flite 2.2. Use x86-64 Linux or WSL with glibc 2.38 or newer and `dpkg-deb`. For an offline build run `python3 linux/panel-voice.py --cache-only` while online to cache the three digest-checked Ubuntu packages under `dev/work/linux/`. Only eight fixed audio clips go into the image.

```sh
python -m pip install pyserial playwright
python -m playwright install chromium
python -c "import ssl; assert ssl.HAS_PSK"
python linux/bridge_trial.py --verify-public firmware/root.squashfs
```

### From stock to both web interfaces

1. **Try the public image and capture two backups.** Follow the [RAM trial and backup procedure](../linux/README.md#build-and-try-the-root-in-ram). Leave the trial powered until both reads and checks finish. If already running a custom release, retain the original stock backups and use the upgrade path.
2. **Prepare the private image.** On a first installation, capture the two factory MAC addresses with `python linux/bridge_macs.py --port PORT STOCK`. Then run `bash firmware/prepare.sh STOCK NEW IP` with the paths and address in the [build procedure](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build). For an upgrade use `bash firmware/prepare.sh STOCK NEW IP CURRENT` to preserve the installed addresses and HTTPS certificate. Keep the complete archive on private storage.
3. **Test in RAM and install.** Follow [the checks for the current disk state](../docs/usb-flash.md#test-install-and-verify). The installer requires a fresh power cycle at each prompt. Never interrupt a write or verification. Use the latest attempted release archive for [stock rollback](../linux/README.md#write-or-restore-p6).
4. **Verify after reboot.** From the same subnet, enter the wired IP address for SolioBridge. HTTP redirects to `https://<leased-ip>/`. Check the certificate against `NEW/access/fingerprint.txt`. [Create the first password](../linux/README.md#first-password) or sign in. Open Zigbee2MQTT from Overview or use `https://<leased-ip>:8080/`.

## Persistence and testing

Only a normal boot from p6 activates p8. A RAM trial reports `temporary`. An installed persistent build reports `p8` on the health page. Use the [reboot check](../linux/README.md#browser-access-over-ethernet) on a fresh setup, then review the [hardware test record](../docs/usb-flash.md#physical-tests-on-stock-v110-sdk-build-197) for coverage and outstanding tests.

**Stock rollback replaces the current data on p8.** The recovery tool saves and verifies a private image of the current data first. Use the complete latest release archive with the [updated restore procedure](../linux/README.md#write-or-restore-p6).

For development see [rebuilding the base](../linux/README.md#optional-base-rebuild-from-source) and the [desktop and command line test suites](../tests/README.md).

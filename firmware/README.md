# Bridge-MT V1.1 firmware

The [base image](root.squashfs) is the exact read-only ARM64 Alpine root that booted on a physical **SONOFF Bridge-MT V1.1, V1.1.0, SDK 197**. It uses SONOFF's signed Linux 6.1.111-rt42 kernel and drivers. Installation replaces the beginning of partition 6. The installed Ethernet system stores application data under its own directory on the existing ext4 partition 8. The bootloader, kernel, recovery filesystem and coordinator firmware remain in place.

| Artifact | Purpose |
| --- | --- |
| [root.squashfs](root.squashfs) and [SHA256SUMS](SHA256SUMS) | Tested build `bridge-mt-c405809beee0`, 42,291,200 bytes. Serves wired health status on port 8082. Also supplies the RAM helper for encrypted transfers. |
| [prepare.sh](prepare.sh) and [web services](../linux/ethernet.cjs) | Add the [SolioBridge dashboard](../linux/index.html), [manager](../linux/manager.cjs), panel controls, [Wi-Fi and Bluetooth](../linux/README.md#wi-fi-and-bluetooth), [Zigbee2MQTT setup](../docs/software.md#serial-compatibility) and a unique HTTPS identity. The resulting image and recovery files stay in `dev/local-backups/`. |
| [Installer](../linux/bridge_flash.py) | Checks both backups, stages install and recovery payloads in RAM, verifies the full disk before and after the write, and checks startup after reboot. |

**Never submit these files to the SONOFF web updater, copy them to the USB update device or write them over the whole disk.** The installed Ethernet image contains a per-device TLS private key. Never share that image or a stock backup.

## Desktop installer

Use **SolioBridge-Installer.exe** for a first install on unmodified SONOFF Bridge-MT V1.1, stock 1.1.0, SDK 197, or for [stock recovery](#restore-sonoff). To upgrade an existing SolioBridge installation, follow the [manual upgrade procedure](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) with its current archive.

Build the installer [from source](#run-or-package-the-installer) or use a published installer and its matching `SHA256SUMS` from the same [release](https://github.com/Hykario/SolioBridge/releases). If no installer is listed, use the source instructions. Before launching, compare the entry with `Get-FileHash .\SolioBridge-Installer.exe -Algorithm SHA256` in PowerShell.

The Windows x64 executable bundles Python, serial support and the public firmware files. For installation it needs **3 GiB free**, Internet access to cache verified build packages on first use and an x86-64 Linux builder. On Windows, use Ubuntu 24.04 in WSL with a regular user. Complete the distribution’s first launch and install the build tools inside Ubuntu with `sudo apt update && sudo apt install squashfs-tools python3 openssl dpkg diffutils ca-certificates`. Recovery runs offline without WSL.

1. With power disconnected, follow the [3.3 V pad map](../docs/README.md#ch340-listening-test). Connect only ground, TX and RX. Keep VCC and FLASH disconnected. Connect wired Ethernet to a trusted network with DHCP. Leave the CH340 attached to the PC and close other serial tools.
2. Launch the installer. Select the adapter and builder if multiple choices appear. Confirm the p6 replacement and choose **Install SolioBridge**. Connect USB-C power when prompted. Keep power connected while the installer handles subsequent boots.
3. Stay nearby. The installer reads the disk twice, checks both captures, reads factory MACs, obtains the Ethernet lease and builds the private image. During the temporary RAM trial, tap the flashing blue button once within 60 seconds. Leave the browser closed. The installer tests both HTTPS services and MQTT with a temporary password, rehearses recovery and checks the live disk before writing p6.
4. After whole-disk verification and reboot, choose **Open dashboard**. Match the displayed certificate fingerprint and [create the permanent password](../linux/README.md#first-password). This requires a separate approval tap. Confirm Zigbee2MQTT is running.
5. Select **Open backups**. Keep the entire installation folder on separate private storage, including `stock/`, `release/`, the recovery tools and any later snapshots. The Windows executable stores runs under `%LOCALAPPDATA%\SolioBridge\<bundle>\dev\local-backups\install-*`. Running from source uses the checkout’s `dev/local-backups/`.

**Cancellation** takes effect at a safe checkpoint before the write. If the installer cannot verify a write, keep power connected and preserve the latest attempted release. Never retry as a fresh installation. See [interrupted recovery](../linux/README.md#write-or-restore-p6).

### Restore SONOFF

**A confirmed restore replaces the current SolioBridge system and settings with this bridge’s original SONOFF disk contents.** It does not roll back the separate MG24 coordinator. Back up Zigbee2MQTT separately.

1. Connect the same CH340 and wired LAN. Choose **Restore SONOFF** and select the installation folder from the **latest attempted write** on this device. For a manually prepared persistent build, select the private archive containing `first.img`, `second.img`, `SHA256SUMS`, `release/` and `transport/`. Only use trusted files from this bridge. Leave at least 362 MiB free in the writable archive.
2. Choose **Check recovery** and power-cycle USB-C at the prompt. The app verifies the archive, checks the data volume identity and saves current p8 under `p8-*/data.img` in the release archive. It verifies the untouched disk regions and rehearses each changed data extent. This stage leaves the device unchanged.
3. Cancel to keep SolioBridge, or choose **Erase SolioBridge and restore SONOFF** within ten minutes. The app rechecks the archive and device, restores changed p8 blocks and the replaced p6 prefix, then compares the full disk with the original SHA-256 before rebooting. Keep every snapshot if recovery is interrupted.
4. A successful result confirms the disk contents and authenticated kernel startup. Find the factory lease on the router and verify the SONOFF web console separately. The temporary maintenance address can differ.

### Run or package the installer

From the checkout use Python 3.13+ with Tk and OpenSSL PSK support. In a virtual environment install `pyserial==3.5`, then run `python linux/installer_ui.py`. On Linux use an ordinary account with access to the serial port. `--check` tests the first available builder and caches the packages without opening a serial port.

To package on Windows x64, run `python -m pip install --require-hashes -r ci/requirements-windows.txt` in a clean Python 3.13 environment, then `python linux/package_installer.py`. The packager checks the Windows executable, desktop and serial modules, TLS libraries and every [public input](../linux/installer_bundle.py) before writing `SHA256SUMS`. Distribute only the executable and checksum from `dev/work/linux/distribution/`.

Run `python -B -m unittest discover -s tests -p "test_installer*.py"` for simulated installer and recovery checks. The desktop workflow has been tested offline. End-to-end desktop installation and physical stock restoration on a spare bridge remain unverified.

## Requirements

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

## From stock to both web interfaces

1. **Try the public image and capture two backups.** Follow the [RAM trial and backup procedure](../linux/README.md#build-and-try-the-root-in-ram). Leave the trial powered until both reads and checks finish. If already running a custom release, retain the original stock backups and use the upgrade path.
2. **Prepare the private image.** On a first installation, capture the two factory MAC addresses with `python linux/bridge_macs.py --port PORT STOCK`. Then run `bash firmware/prepare.sh STOCK NEW IP` with the paths and address in the [build procedure](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build). For an upgrade use `bash firmware/prepare.sh STOCK NEW IP CURRENT` to preserve the installed addresses and HTTPS certificate. Keep the complete archive on private storage.
3. **Test in RAM and install.** Follow [the checks for the current disk state](../docs/usb-flash.md#test-install-and-verify). The installer requires a fresh power cycle at each prompt. Never interrupt a write or verification. Use the latest attempted release archive for [stock rollback](../linux/README.md#write-or-restore-p6).
4. **Verify after reboot.** From the same subnet, enter the wired IP address for SolioBridge. HTTP redirects to `https://<leased-ip>/`. Check the certificate against `NEW/access/fingerprint.txt`. [Create the first password](../linux/README.md#first-password) or sign in. Open Zigbee2MQTT from Overview or use `https://<leased-ip>:8080/`.

## Persistence and testing

Only a normal boot from p6 activates p8. A RAM trial reports `temporary`. An installed persistent build reports `p8` on the health page. Use the [reboot check](../linux/README.md#browser-access-over-ethernet) on a fresh setup, then review the [hardware test record](../docs/usb-flash.md#physical-tests-on-stock-v110-sdk-build-197) for coverage and outstanding tests.

**Stock rollback replaces the current data on p8.** The recovery tool saves and verifies a private image of the current data first. Use the complete latest release archive with the [updated restore procedure](../linux/README.md#write-or-restore-p6).

For development see [rebuilding the base](../linux/README.md#optional-base-rebuild-from-source). To run offline installer tests use `python -B -m unittest discover -s tests -p "test_bridge_*.py"`. They use synthetic disks and simulated UART responses.

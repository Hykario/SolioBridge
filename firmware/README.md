# Bridge-MT V1.1 firmware

[Install SolioBridge](../docs/install.md) · [Restore SONOFF](../docs/restore.md#restore-sonoff) · [Build the installer](#run-or-package-the-installer) · [Manual setup](#manual-installation-and-upgrades)

The [base image](root.squashfs) is the read-only ARM64 Alpine root for **SONOFF Bridge-MT V1.1, SDK 197**. It includes Zigbee2MQTT 2.15.0 and zigbee-herdsman 11.4.3. It uses SONOFF's signed Linux 6.1.111-rt42 kernel and drivers. Installation replaces the beginning of partition 6. The installed Ethernet system stores application data under its own directory on the existing ext4 partition 8. The bootloader, kernel, recovery filesystem and coordinator firmware remain in place.

The [current image](SHA256SUMS) is 42,545,152 bytes. It retains the wired RAM helper (`bridge-mt-c405809beee0`, health port 8082) from the physically tested image. The SHA-256 distinguishes the two images. The [Zigbee service](../linux/recovery.md#development-firmware) was tested on hardware. A fresh installation of the updated base still needs a physical test.

**Never submit these files to the SONOFF web updater, copy them to the USB update device or write them over the whole disk.** The installed Ethernet image contains a per-device TLS private key. Never share that image or a stock backup.

## How the desktop installer works

Windows and Linux use the same signed SBU v2 package as the [dashboard updater](../linux/recovery.md#dashboard-updates). It contains the base image, [Wi-Fi tools and voice prompts](../docs/components.md#desktop-installer-assets). The installer authenticates numbered betas, RCs and stable packages and verifies each section before opening the serial port. Only the two reviewed public images can be transferred in plain text. The installer uses the selected image’s exact digest for upload, RAM and saved recovery checks. **Licenses** opens the bundled [third-party notices](../licensing/README.md).

1. The installer checks the bootloader, reads the disk twice and verifies both copies, the [partition map](../docs/usb-flash.md#live-storage-inspection) and kernel checksums.
2. It builds a private image with this bridge’s factory addresses, stock radio drivers and a unique HTTPS identity. It saves the complete recovery folder in Documents before testing. The folder name and `stock-version.txt` record the original SONOFF version from `CUBE_VERSION` in the captured p6 `/etc/profile`. A cached update on p8 has no effect on this label.
3. The installer generates a fresh password and sends its salted hash over UART to the RAM trial. The trial stores the hash only in tmpfs. The installer signs in over pinned HTTPS, checks both web apps and MQTT, and signs out automatically. Restarting clears the trial login. The installer rehearses rollback and rechecks the live disk before writing.
4. After writing the p6 prefix, it verifies all 480 MiB and checks authenticated startup, persistent storage, MQTT and both HTTPS services. See the [physical test results](../docs/usb-flash.md#firmware-readiness-check).

## Run or package the installer

Matter is included in the signed firmware. When building firmware, run `python -B linux/matter/build.py` with Node.js 24 and npm before signing a package or running `prepare.sh`. Both check the [tested worker](../linux/sensors.md#build-and-verification) against its reviewed checksum. Installing a signed package needs no npm setup.

On **Linux x64**, install Rust via rustup, a C toolchain, Make and Perl. Run `bash installer/package-unix.sh` from the repository root. It creates a Linux tarball and its checksum under `dev/work/linux/distribution/`.

On **Windows**, use stable Rust for `x86_64-pc-windows-gnu` with MinGW-w64 GCC, `windres` and `objdump` on PATH. Set `OPENSSL_DIR` to a matching static OpenSSL installation with PSK support. Without this variable, the build uses the locked OpenSSL source and needs Perl and Make.

From the repository root in PowerShell, run `.\installer\package.ps1`. The [packager](../installer/package.ps1) runs the Rust tests and checks the executable, icon resources and runtime dependencies. For distribution, use the locked vendored OpenSSL build with `OPENSSL_DIR` unset. Follow the [release procedure](../licensing/README.md#preparing-a-release) to include the matching sources and checksums.

Run the executable with `--check` to verify encrypted transfer support, write access and free space. Use `--verify-package FILE.sbu` to authenticate the selected firmware. Use `--verify-archive FOLDER` to verify a local private release. All three checks run offline, leave the serial port closed and return exit code zero on success. See the [offline tests](../tests/README.md) and [physical test record](../docs/usb-flash.md#firmware-readiness-check).

## Manual installation and upgrades

For an installed SolioBridge v1.2.0 or later, use [dashboard updates](../linux/recovery.md#dashboard-updates) over Ethernet or Wi-Fi, including for [development builds](../linux/recovery.md#development-firmware). Prepare a private image only for first installation or hardware recovery.

### Requirements

These tools are for the command-line procedure. Desktop installer users can skip this section.

- Check the [boot, radio and storage requirements](../docs/usb-flash.md#firmware-readiness-check). Use stable USB-C power, a trusted wired network with DHCP and the [3.3 V CH340 UART connection](../docs/usb-flash.md#confirmed-u-boot-console-access). Keep the FLASH pads open.
- On the UART host, use Python 3.13 or newer with OpenSSL PSK support. The browser check also needs Node.js, Python Playwright and Chromium. Run the following in a Python virtual environment from the repository root.
- Build the private release as an ordinary user on Linux or WSL with Bash, Python 3.12+, OpenSSL and squashfs-tools with XZ. The packaging test used squashfs-tools 4.6.1. Allow about 1 GiB per backup archive plus 298 MiB per live p8 snapshot, temporary build space and an optional 480 MiB comparison image. The bundled base needs no SDK, npm install or QEMU.
- The private build checks the [pinned Alpine packages](../linux/radio-pack.json) for Wi-Fi and SSH. For offline use, cache the five APKs in `dev/work/linux/`.
- The [speech builder](../linux/panel-voice.py) uses the bundled [Heart recordings](../docs/components.md#voice-recordings) offline. Only the audio files go into the image.

```sh
python -m pip install pyserial playwright
python -m playwright install chromium
python -c "import ssl; assert ssl.HAS_PSK"
python linux/bridge_trial.py --verify-public firmware/root.squashfs
```

### Prepare a private image

- **From stock**, [try the base in RAM and capture both backups](../linux/README.md#build-and-try-the-root-in-ram). Keep the trial powered until both reads and checks finish.
- **For a loader replacement**, save a [dashboard backup](../linux/README.md#backup-and-restore) if the bridge is reachable. Use this bridge’s original stock captures and current release archive to preserve its addresses and HTTPS identity.

Follow the [build procedure](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) and [test and install steps](../docs/usb-flash.md#test-install-and-verify). Keep manual builds in `dev/local-backups/`. Save the complete archive from the latest attempted write on separate private storage.

## Persistence and testing

Only a normal boot from p6 activates p8. A RAM trial reports `temporary`. An installed persistent build reports `p8` on the health page. Use the [reboot check](../linux/README.md#browser-access-over-ethernet) on a fresh setup, then review the [hardware test record](../docs/usb-flash.md#physical-tests-on-stock-v110-sdk-build-197) for coverage and outstanding tests.

**Stock rollback replaces the current data on p8.** The recovery tool saves and verifies a private image of the current data first. Use the complete latest release archive with the [updated restore procedure](../linux/README.md#write-or-restore-p6).

For development see [rebuilding the base](../linux/README.md#optional-base-rebuild-from-source) and the [desktop and command line test suites](../tests/README.md).

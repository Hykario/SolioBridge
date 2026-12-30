# Bridge-MT V1.1 maintenance

Use these tools on a [compatible Bridge-MT](../docs/usb-flash.md#firmware-readiness-check). Keep both original disk reads and the latest private release archive. The [verified recovery procedure](README.md#write-or-restore-p6) still requires the factory p7 filesystem, the authenticated p5 kernel, UART and Ethernet. **Leave p7 intact.**

## Downloaded OTA cache on p8

SolioBridge never runs the SONOFF updater. The only deletion candidate is the unused download at `/.bridge/ota/downloaded/SStarOta.bin.gz`. The separately staged `/SStarOta.bin.gz` and every other vendor file stay in place.

The [cleanup tool](p8_cleanup.py) recognizes two layouts inspected offline in stock captures. All sizes below are in bytes.

| Download | Outer archive | Sole tar member `SStarOta_core.bin.gz` | p6 image |
| --- | ---: | ---: | ---: |
| [V1.2.0](../docs/software.md#v120-package-observed-on-v11) | 98,022,215 | 98,007,687 | 83,623,936 |
| V1.3.0 (p6 profile) | 100,906,980 | 100,892,092 | 86,511,616 |

Both contain exactly three image records. The tool checks their names, targets, sizes and masks, compares the 655,360-byte p3 image with stock and checks the SquashFS headers and padding of p6 and the 14,331,904-byte p7 image. These checks identify the cache layout. They do not authenticate firmware. The file must also be a regular, root-owned file with a single link, and its SHA-256 must match the download in the same bridge’s original stock archive. An older snapshot with a different package fails this check even if both layouts are known.

Use an ordinary Linux account with Python 3.13, OpenSSL PSK support, pyserial and e2fsprogs. Allow at least 1 GiB of free space for the stock working copy and two live captures. `CURRENT` is the [installed personalized archive](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) containing `first.img`, `second.img`, `release/` and `transport/`. Run commands from the project root.

```sh
python3 -B linux/p8_cleanup.py CURRENT --snapshot CURRENT/p8-EXAMPLE/data.img
python3 -B linux/p8_cleanup.py CURRENT --port PORT
```

The first command audits an existing private snapshot offline. The second boots the factory p7 maintenance shell, captures unmounted p8, rehearses stock recovery and checks the installed p6 prefix. Both leave the disk unchanged. Each hardware invocation requires an orderly shutdown followed by a fresh power cycle at the prompt.

On a spare bridge with verified backups, the explicit command `python3 -B linux/p8_cleanup.py CURRENT --port PORT --remove-cached-ota` repeats the live checks before [removing the single cache file](p8-cleanup.sh). It rechecks the full p8 hash immediately before mounting, then checks the target again. It unmounts and captures p8 again. Both snapshots must have the expected ext4 identity, a clean journal and a passing [read-only filesystem check](https://man7.org/linux/man-pages/man8/e2fsck.8.html). It compares file names, ownership, permissions, inodes and contents in `/bridgemax/`, `/tee/fs/` and `/.bridge-cube/data/`. Keep the snapshots private. Never flash an edited copy.

**Validation so far.** [Synthetic tests](../tests/test_p8_cleanup.py) used a full-size ext4 image and a simulated maintenance shell. A separate ARM64 QEMU run mounted a synthetic 311,948,288-byte ext4 partition and removed a sparse test file at the approved path. Post-run `e2fsck -fn`, UUID and protected-tree comparisons passed. The physical procedure still needs a cold boot, comparison of both factory MACs and settings, and a fresh MQTT event from a previously paired device.

## Standalone recovery candidate

The [builder](recovery-root.sh) extracts only ARM64 BusyBox and musl from the pinned public root. It creates a separate XZ SquashFS with the UART shell and the utilities used by the existing recovery writers. It contains no vendor identity reader. The public RAM bootstrap still supplies Node for encrypted private transfers.

Build as an ordinary Linux user with squashfs-tools and `qemu-aarch64`. For the virtual boot use `qemu-system-aarch64` and the [virtual root-test kernel](README.md#bridge-mt-v11-hardware-profile). Enable SquashFS XZ, devtmpfs and virtio. This fixture uses a kernel built without swap. Set `QEMU` to the emulator path and pass `--kernel PATH` for a different root-test kernel if needed.

```sh
bash linux/recovery-root.sh
python -B tests/test_recovery_boot.py
python -B tests/test_recovery_boot.py --installed
```

**Virtual result.** The 786,432-byte candidate booted read-only under QEMU virt with four Cortex-A35 CPUs, 507 MiB RAM and the development kernel. The [fixture](../tests/test_recovery_boot.py) starts the shell as PID 1, stages the data in RAM and remaps the guarded writers to synthetic virtio device numbers. A 4 KiB synthetic p6 prefix was upgraded to 8 KiB. After changing one sector on p8 and corrupting one sector of the new p6 prefix, the fixture recovered a 16 MiB p8 extent and restored the original p6 bytes. Both the guest and host verified all 503,316,480 bytes against the fixture’s initial archive.

The test passed with an independent recovery disk and again with `--installed` booting directly from synthetic p7. The second fixture starts with the candidate already present on p7 in both synthetic reference images. Its rollback preserves that baseline. It does **not** restore the factory p7 filesystem.

The test excludes physical boot authentication, Ethernet transfer, private data and replacement of p7 itself. The current disk checks require **original p7 bytes**. Before any replacement, demonstrate an independent boot and complete recovery using a spare bridge’s own archive. A physical replacement also needs an independent way to restore p7 while it is unmounted and to read the factory addresses. Repeat the upgrade and full stock recovery with the replacement in place. There is no p7 writer.

## Offline application updates

On an installed Bridge-MT V1.1 with the package loader, open the HTTPS dashboard on your LAN. The bridge and browser need no Internet connection. Older installations without the picker need a one-time [personalized firmware upgrade](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) to add the loader.

1. Save a [dashboard backup](README.md#backup-and-restore). Keep the signed `.sbu` file separately.
2. Select **Updates → Choose update package** and open the file. Check the current and proposed **Dashboard & gateway** versions. Cancel to leave the system unchanged.
3. Select **Install & restart**. Leave power connected. Sign back in and check the version before restarting again. The first successful dashboard status response commits the update. If the gateway restarts before that, it returns to the previous verified application or the built-in version.

Use the same signed `.sbu` as the desktop installer. The browser checks the four section hashes locally and sends only the signed header and application files (up to 1 MiB) to the bridge. The [loader](app-update.cjs) requires a newer stable version with the matching board, SDK, kernel and application API. It verifies the signature and target before saving, reads back the staged file on p8 and verifies it again on startup. Only the unprivileged gateway loads the approved files. A physical factory reset removes the application package. Dashboard backups exclude it.

The **Build** row identifies the base firmware. Changing Linux, hardware drivers, Zigbee2MQTT itself or the recovery tools requires a [full system upgrade](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build). Source archives, approval JSON, disk images and SONOFF packages cannot be installed through the picker.

### Preparing a package

The [release packager](../ci/prepare_release.py) creates one signed package from the reviewed source archive. For a local build on an offline signing workstation, review the [application file list](app-update.cjs), [system files](../installer/firmware.json) and pinned base. Set the [policy](updates.cjs) version to the new firmware tag. For example, with the policy set to `v1.1.0`, run

```sh
node ci/sign-update.cjs package v1.1.0 SolioBridge-v1.1.0.sbu /offline/soliobridge.pem
```

The signer also accepts `-` for a PEM on standard input. It never replaces an existing output. Keep the private key outside the checkout and distribute only the signed package to the bridge owner.

## Signed GitHub updates

**Updates → Check GitHub Releases** queries the public [SolioBridge releases](https://github.com/Hykario/SolioBridge/releases) on demand. No credentials, device identity or private archive are sent. The [checker](updates.cjs) examines the first 30 releases and at most five newer packages. It filters out drafts and prereleases, verifies the signed board, SDK, kernel, version, byte count and SHA-256, then offers to save the selected signed manifest after confirmation. It uses the [GitHub releases API](https://docs.github.com/en/rest/releases/releases) and [release asset downloads](https://docs.github.com/en/rest/releases/assets).

**Version 1.0.0 is the first build with a pinned update key.** Its [read-only policy](updates.cjs) contains the Ed25519 public key and installed tag. Only newer stable releases qualify. A pre-1.0 installation needs a [manual upgrade](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) using reviewed sources and its own private archive. Use the update checker after booting from persistent storage and synchronizing the clock.

GitHub [limits anonymous API requests](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) by public IP address. Other devices on the same connection can use up the quota. Version 1.0.0 reports this as a clock or connection error. If the bridge time and network are correct, wait for the quota to reset before checking again. The updated dashboard shows the retry time in your browser’s local time zone. The bridge pauses checks across all sessions until then. Select **Check GitHub Releases** again when the button becomes available.

Maintainers should keep the matching private key offline and retain an encrypted recovery copy. Advance the firmware policy tag for each package. The installer has its own version. Follow the [source distribution requirements](../licensing/README.md#preparing-a-release), then run the [packager](../ci/prepare_release.py) from a clean, reviewed checkout. For a protected key store, pass `-` and supply the PEM on standard input.

```sh
python -B ci/prepare_release.py v1.1.0 /offline/soliobridge.pem
```

Review the seven output files under `dev/work/linux/release/v1.1.0/` and attach them together to the matching GitHub tag. The [signer](../ci/sign-update.cjs) signs the board-specific manifest including the source archive’s size and SHA-256. The signed `.sbu`, desktop installers and third-party source bundle have separate entries in `SHA256SUMS`. Never sign or publish a personalized image.

On the trusted PC, use the tool from the **currently installed release** to revalidate the saved manifest and download the exact signed archive to a new file.

```sh
node linux/updates.cjs download APPROVAL.json NEW.tar.gz
```

Only after verification succeeds, extract to a fresh directory. Follow the [personalized upgrade procedure](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) from those sources with `CURRENT` to retain the factory addresses and HTTPS identity. Confirm installation explicitly with `--install` after the dry run. The dashboard cannot write to its mounted root.

If a write is interrupted, keep the **latest attempted** private archive and both original stock captures. Follow [stock recovery](README.md#write-or-restore-p6) before another installation. [Offline tests](../tests/test_updates.cjs) cover signatures, compatibility, version ordering, payload integrity and overwrite refusal. The [hardware test record](../docs/usb-flash.md#firmware-readiness-check) distinguishes the physical upgrade from the simulated mid-write interruption.

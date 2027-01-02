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

Use an ordinary Linux account with Python 3.13, OpenSSL PSK support, pyserial and e2fsprogs. Allow at least 1 GiB of free space for the stock working copy and two live captures. Use the desktop installer's complete backup folder as `CURRENT` if its personalized image is still installed. After an upgrade use the [installed personalized archive](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) containing `first.img`, `second.img`, `release/` and `transport/`. Run commands from the project root.

```sh
python3 -B linux/p8_cleanup.py CURRENT --snapshot CURRENT/p8-EXAMPLE/data.img
python3 -B linux/p8_cleanup.py CURRENT --port PORT
```

The first command audits an existing private snapshot offline. For a desktop installer folder the snapshot is under `CURRENT/release/p8-*/data.img`. The second boots the factory p7 maintenance shell, captures unmounted p8, rehearses stock recovery and checks the installed p6 prefix. Both leave the disk unchanged. At the UART prompt use **Restart bridge** in the dashboard for an orderly shutdown. Keep power and Ethernet connected through verification.

On a spare bridge with verified backups, the explicit command `python3 -B linux/p8_cleanup.py CURRENT --port PORT --remove-cached-ota` repeats the live checks before [removing the single cache file](p8-cleanup.sh). It rechecks the full p8 hash immediately before mounting, then checks the target again. It unmounts and captures p8 again. Both snapshots must have the expected ext4 identity, a clean journal and a passing [read-only filesystem check](https://man7.org/linux/man-pages/man8/e2fsck.8.html). It compares file names, ownership, permissions, inodes and contents in `/bridgemax/`, `/tee/fs/` and `/.bridge-cube/data/`. Keep the snapshots private. Never flash an edited copy.

After deletion the tool repeats the restore rehearsal with a separate unmounted snapshot. This verifies the changed p8 extents against the stock images and checks the rest of the disk, including factory p7 and the installed p6 image. [Restore SONOFF](../docs/restore.md#restore-sonoff) restores the original p8 contents, including the download if present in the selected backup. Keep both snapshots and the full installer folder. A snapshot alone cannot restore the bridge.

**Virtual validation.** [Synthetic tests](../tests/test_p8_cleanup.py) used a full-size ext4 image and a simulated maintenance shell. A separate ARM64 QEMU run mounted a synthetic 311,948,288-byte ext4 partition and removed a sparse test file at the approved path. Post-run `e2fsck -fn`, UUID and protected-tree comparisons passed.

**Physical cleanup on Bridge-MT V1.1, stock V1.1.0, SDK 197.** Two matching unmounted p8 captures preceded removal of the 100,906,980-byte V1.3.0 download. A fresh capture showed 286,851 free 1 KiB blocks, up from 188,308 (+96.2 MiB). Of the 280.13 MiB free, ext4 reserved 15,228 blocks (14.87 MiB), leaving 265.26 MiB outside the reserve. Both filesystems passed `e2fsck -fn`. An offline comparison found unchanged names, inode numbers, permissions, ownership and regular file contents for all 117 remaining directory and file entries.

The read-only restore rehearsals verified five changed p8 extents before cleanup and six afterward. The UUID, both factory MACs, p7 and the installed p6 image matched. After a software restart the bridge reported persistent storage, running Zigbee2MQTT and local MQTT online. Both HTTPS ports presented the archived certificate. The coordinator had no paired devices.

**Installer rollback test.** The [offline Windows test](../tests/README.md) combined the actual post-cleanup snapshot and 50,892,800-byte installed image with the earlier installer backup for a 50,126,848-byte image. The test rejected a one-byte p7 change. With original p7 intact, the restored 503,316,480-byte disk matched the original SHA-256 in memory. This test did not write SONOFF back to the device.

## Standalone recovery candidate

A dashboard backup can restore SolioBridge settings over the LAN. Returning to SONOFF also replaces the running root filesystem. The [p6](p6-write.sh) and [p8](p8-write.sh) writers require a read-only factory p7 boot with both target partitions unmounted. A network-only stock restore still needs a verified way to reach that environment and reestablish the encrypted connection. Use the [installer recovery procedure](../docs/restore.md#restore-sonoff) for a stock restore.

The [builder](recovery-root.sh) extracts only ARM64 BusyBox and musl from the pinned public root. It creates a separate XZ SquashFS with the UART shell and the utilities used by the existing recovery writers. It contains no vendor identity reader. The public RAM bootstrap still supplies Node for encrypted private transfers.

Build as an ordinary Linux user with squashfs-tools and `qemu-aarch64`. For the virtual boot use `qemu-system-aarch64` and the [virtual root-test kernel](README.md#bridge-mt-v11-hardware-profile). Enable SquashFS XZ, devtmpfs and virtio. This fixture uses a kernel built without swap. Set `QEMU` to the emulator path if needed. If the guest lists the virtio disks but cannot mount the SquashFS root, check for `CONFIG_SQUASHFS_XZ=y`. To select the XZ-capable stock-root test kernel, append `--kernel dev/work/linux/out/stock-root-virt/Image` to each Python command.

```sh
bash linux/recovery-root.sh
python -B tests/test_recovery_boot.py
python -B tests/test_recovery_boot.py --installed
```

**Virtual result.** The 786,432-byte candidate booted read-only under QEMU virt with four Cortex-A35 CPUs, 507 MiB RAM and the development kernel. The [fixture](../tests/test_recovery_boot.py) starts the shell as PID 1, stages the data in RAM and remaps the guarded writers to synthetic virtio device numbers. A 4 KiB synthetic p6 prefix was upgraded to 8 KiB. After changing one sector on p8 and corrupting one sector of the new p6 prefix, the fixture recovered a 16 MiB p8 extent and restored the original p6 bytes. Both the guest and host verified all 503,316,480 bytes against the fixture’s initial archive.

With a separate boot disk, the guest started with all 25,577,472 bytes of synthetic p7 zeroed and the partition table intact. The installation check rejected the disk. The guest restored p7 from the synthetic archive while it was unmounted, verified the full partition hash and completed the p6 upgrade.

The guest then wrote the candidate to synthetic p7. The normal recovery check refused the changed partition. Restoring p7 and verifying the readback allowed p8 and p6 recovery to proceed. The `--installed` run booted directly from synthetic p7 and preserved its initial candidate image throughout rollback.

**Offline check with a V1.1 backup.** A copy in memory combined the 50,900,992-byte SolioBridge p6 image with the verified post-cleanup p8 snapshot. Zeroing p7 broke the [restore plan](bridge_flash.py) checksum for the area outside the p6 image. Copying p7 from the second verified stock read restored that checksum. Rolling back six p8 extents and the p6 prefix reproduced the original SHA-256 across all 503,316,480 bytes. This check used no physical writer.

**Physical RAM rehearsal on Bridge-MT V1.1, SDK 197.** The authenticated p5 kernel started a maintenance shell on read-only SolioBridge p6. Factory p7 stayed unmounted. With the SD NAND set read-only, the test checked the installed p6 prefix, the p8 identity and a fresh unmounted p8 capture against the full disk. The candidate shell ran in a chroot on zram. After a reset, the blank RAM disk received all 25,577,472 p7 bytes from this bridge’s verified backup over encrypted Ethernet. The readback matched. The archived tools running from RAM read both original factory MACs with p8 mounted read-only and journal replay disabled.

The bridge reconstructed the original disk in thirty 16 MiB windows. It used the archived p6 prefix, the p7 copy read back from RAM and ten changed p8 extents from the same unit’s backup. All remaining bytes came from read-only flash. The reconstruction skipped the entire on-board p7 range. Direct I/O to zram failed the first window’s readback. Buffered writes with `fsync` and `blockdev --flushbufs` on zram before each readback passed every window check. SHA-256 over all 503,316,480 bytes matched both original disk reads.

The physical disk’s full SHA-256 was unchanged after the rehearsal. After a normal authenticated reboot, the installed build, HTTPS identity, persistent storage, Zigbee2MQTT and local MQTT were available again.

The installer requires **original p7 bytes**. It cannot repair p7 from a backup while running from that partition. The RAM rehearsal still requires a working p6 and leaves the physical p7 untouched. Before any replacement, prove boot without either filesystem and restore the original p7 while unmounted on a spare bridge. Repeat the upgrade and full stock recovery with the replacement in place. There is no physical p7 writer.

## Dashboard updates

**After installing SolioBridge v1.2.0 or later, leave the case closed.** Use Ethernet or Wi-Fi for system and Zigbee2MQTT updates, including [development firmware](#development-firmware). Keep the complete private installation archive for [emergency recovery or returning to SONOFF](../docs/restore.md).

Installations made with v1.0.x or v1.1.0 lack the system loader. Those older versions still require a [personalized hardware upgrade](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) to gain system updates. Keep the existing archive, HTTPS identity and live p8 data.

On a Bridge-MT V1.1 with persistent storage, sign in to the HTTPS dashboard on your LAN. Save an [encrypted backup](README.md#backup-and-restore) and a native Zigbee2MQTT backup first.

Check that Zigbee2MQTT reports **Running** before starting the update. The v1.2.0 boot supervisor expects the same gateway state after the update. Starting from **Setup ready** causes it to roll back when the new system resumes the network. If v1.2.0 shows onboarding, restore the matching Zigbee2MQTT backup first. Keep the original installer archive and avoid generating new network keys.

1. Open **Updates** for the entire bridge system including Zigbee2MQTT. For the service alone, open **Zigbee2MQTT** and use the **Zigbee2MQTT updates** card.
2. Select **Check for updates**, then **Review** beside a release. To install offline, select **Choose file** and open a signed `.sbu` file.
3. Check the versions and select **Install**. The bridge restarts. Leave power connected until the startup check finishes. Sign in again and check the versions, network and paired devices. If startup fails, allow the bridge to reboot again.

**SolioBridge** shows one version for the running system, dashboard and gateway. **Zigbee2MQTT** identifies the running Zigbee service. The system includes Alpine user space, the dashboard, gateway, hardware services, network tools, backup and recovery export tools and the bundled Zigbee2MQTT. A separate Zigbee update switches only the Zigbee service and its dependencies. The updater rejects downgrades of Zigbee2MQTT or zigbee-herdsman. It never runs npm on the device.

**If a newer Zigbee2MQTT version is missing**, check the message below the buttons. When no signed update qualifies, a manual check also looks up the latest stable Zigbee2MQTT release on GitHub. That version is informational until a signed SolioBridge package includes it. The service schedule never installs a full system update.

**Existing installations through v1.2.1** need one signed system update containing the new boot verifier. Use **Updates** over Ethernet or Wi-Fi. Leave p6 intact. After that, the **Zigbee2MQTT** page installs the service and its matching zigbee-herdsman library together, keeping the running SolioBridge version. Neither update flashes the MG24 coordinator.

The selected system verifies a separate service inbox after the installed loader finishes selecting the system. The signed archive includes the [network resume guard](bridge-zigbee.cjs) for that driver. At boot, the verifier checks that Zigbee2MQTT requires the signed driver version and resolves it from the verified archive. The gateway loads the guard from the same read-only directory when resuming an existing network.

The original bootloader, signed Linux 6.1.111-rt42 kernel on p5, personalized p6 and factory recovery on p7 stay intact. The runtime references the installed device certificate, MAC addresses, p8 identity and original AIC modules and firmware. The current public package does not distribute replacements for those vendor drivers. A rebuilt public base may supply a complete kernel-matched radio set only when its files match one reviewed [radio manifest](radio-pack.json) variant. Partial and mixed sets fail packaging. Changes to the kernel, early boot supervisor or factory recovery require a separate hardware-specific procedure. Keep the [verified recovery path](README.md#write-or-restore-p6).

**2.15.0 compatibility check.** The signed v1.2.1 header identifies Zigbee2MQTT 2.14.4 and zigbee-herdsman 11.3.0. [Zigbee2MQTT 2.15.0](https://github.com/Koenkk/zigbee2mqtt/blob/2.15.0/package.json) depends on 11.4.3. In an isolated Node.js 24 copy with the guard pinned to 11.4.3 for testing, all seven [Zigbee tests](../tests/test_zigbee.cjs) passed, including database import and simulated Ember startup mismatches. A disposable test signature covered the 2.15.0 and 11.4.3 archive. Offline staging, extraction, dependency verification and commit preserved the system version.

### Automatic updates

Each schedule is off by default. Open **Updates** for the full system, including Zigbee2MQTT, or **Zigbee2MQTT** for the service alone. Turn on **Automatic updates**, choose a **Daily check** time and select **Save**. Each installation restarts the bridge without another prompt. Choose times when a brief interruption to Zigbee and MQTT is acceptable.

The bridge checks signed stable SolioBridge releases on GitHub, even with the dashboard closed. The service schedule selects the newest compatible Zigbee2MQTT version with the same or a newer zigbee-herdsman version. It installs only the service archive and leaves the system version unchanged. If both checks are due in the same minute, the bridge checks once and gives a full system update priority. It can still install a service update if no system update qualifies.

Both schedules use the [bridge clock and time zone](network.md#clock). The clock must be synchronized, Zigbee2MQTT must be running and the local broker must be online if enabled. A manual transfer has priority. Each schedule runs at most once per local date. If the selected minute is missed, including during the spring clock change, the bridge waits for the next scheduled day. A repeated hour in autumn does not trigger a second check.

Each panel shows its last result. A failed check or download leaves the running version in place. After a rollback the bridge disables only the schedule that triggered the installation. Check the running version, storage and gateway before enabling it again. Both schedules survive reboots and upgrades. A factory reset removes them.

### Development firmware

Use signed local packages with a numbered beta or release candidate. For example, `v1.2.1-beta.1` can advance to `v1.2.1-beta.2`, then `v1.2.1-rc.1` and finally `v1.2.1`. The bridge compares sequence numbers numerically. A renamed file retains its signed version. Automatic and manual GitHub checks offer stable releases only.

**Originally installed v1.2.0?** That loader accepts only numeric releases. In **Updates**, install the signed stable v1.2.1 system package or a newer stable release containing the new supervisor when available. Wait for startup validation to finish. You can then use **Choose file** for a strictly newer beta or RC, for example `v1.2.2-beta.1` after `v1.2.1`. A v1.2.1 beta predates the final v1.2.1 release. Changing its filename cannot make it eligible.

On a new installation with prerelease support, use **Choose file** directly. Always use the signed system package to change the SolioBridge version. A Zigbee2MQTT-only update leaves the system and its supervisor in place.

**Separate service trial on Bridge-MT V1.1.** A signed local system update from v1.2.1 to v1.2.2-beta.2 kept Zigbee2MQTT 2.14.4 and zigbee-herdsman 11.3.0. After the system committed, the bridge received just the 12,925,700-byte service section from v1.2.2-beta.3 through the Zigbee2MQTT update endpoint. The second trial committed 2.15.0 and 11.4.3. The authenticated Zigbee2MQTT WebSocket reported the same coordinator, EmberZNet 8.0.2 build 397, channel, PAN identifiers and 59 paired devices. Joining stayed closed. A further software restart loaded the committed pair with the same system build and HTTPS identity. Zigbee2MQTT connected to the configured MQTT broker and logged new device publishes. After the initial state replay, the WebSocket delivered nine live reports from three devices. The bridge reported 161 MiB free on p8. Cold power-on and forced rollback remain untested on this hardware.

**Desktop and full system packages.** The current public image and signed full system include Zigbee2MQTT 2.15.0, zigbee-herdsman 11.4.3 and the reviewed startup guard. Earlier installers pinned only the original image, which caused them to reject beta.3. Updated Windows and Linux x64 installers verified the signed v1.2.2 beta.2, beta.3 and beta.4 packages and rejected an untrusted key. Windows also rejected a one-byte modification. The original image remains pinned for existing packages and recovery archives. The selected image must match its own digest at every readback.

### Data and rollback

The manager checks the signed target and version before staging. It writes one selected section on p8, flushes it and verifies its SHA-256. A running Zigbee network must shut down cleanly and produce a fresh coordinator backup. At boot the [supervisor](boot-update.cjs) verifies the package again. It requires space for the staged section, a complete copy of the SolioBridge data tree and an 8 MiB reserve. A failed copy or comparison cancels the trial.

The supervisor keeps the original `bridgemax` directory private while the candidate uses a verified copy, including login, Wi-Fi, SSH, gateway, paired devices, MQTT and sensor data. It reads a system image into an empty RAM disk, checks its full digest and mounts it read-only. Independent Zigbee updates use a read-only RAM directory. Stored packages are verified again at every startup. A physical factory reset clears user data and retains committed software.

The original v1.2.0 loader authenticates the stable system on each boot. That system stays on p8 and occupies zram0 while its supervisor checks subsequent packages. A later system uses a [separate RAM disk](https://docs.kernel.org/6.1/admin-guide/blockdev/zram.html#add-remove-zram-devices). This costs one extra image in storage and RAM. New installations handle updates directly from p6. Both paths use the same signature, readback and startup checks. Neither writes the boot partitions.

A system trial keeps the committed service archive available for rollback. The next boot after a successful system update retires that archive. Commit requires four consecutive successful checks of the running versions (including both Zigbee packages), persistent storage, HTTPS startup, the previous gateway mode and the local broker when enabled. Until then configuration writes are blocked. A watchdog restarts the bridge on timeout. A restart before commit restores the original directory and previous software. The rollback covers files on p8. It cannot rewind the separate MG24 chip or changes made by external devices during a trial.

**Offline tests.** The [original v1.2.0 loader](../tests/test_installed_loader.cjs) rejected a direct beta, accepted a signed stable test package and recovered interrupted data switches. The stable supervisor then accepted a newer beta, RC, final release and standalone Zigbee2MQTT update. After damage to the system package, the supervisor accepted a fresh system update and retained the test pairing database. The v1.2.1 loader left the independent service transfer for the selected system, recovered an interrupted trial and retained the committed pair after a simulated restart. The [slot tests](../tests/test_update_slots.cjs) cover interrupted transfers, modified files and failed copies. The [schedule tests](../tests/test_update_schedule.cjs) check automatic updates and their interaction with manual uploads.

An ARM64 virtual boot with a disposable signing key verified the full system and mounted the 2.15.0 and 11.4.3 service archive read-only over simulated older versions. The database was restored on rollback. The fixture and signed v1.2.2-beta.4 package had byte-identical public images and service archives. The Windows installer built a personalized beta.4 image offline from temporary copies of a verified stock capture and verified the resulting recovery archive. It also verified an existing archive with the original public helper. These tests did not write a physical bridge.

The [ARM64 rehearsal](../tests/test_update_boot.py) used a 507 MiB virtual machine, a Linux 6.1.111-rt42 test kernel and disposable signing keys. It mounted the same 45,686,784-byte v1.2.1-beta.3 test image twice to exercise the supervisor and subsequent system mounts. Both zram0 and dynamically allocated zram1 passed full SHA-256 readback. The trial used a separate copy of the test database and committed after four simulated healthy responses. The Matter pairing window opened and closed. The same checks passed with two virtual block devices in place of zram. A [separate virtual boot](../tests/test_hardware_lan.py) of the personalized beta verified MQTT, Zigbee2MQTT setup and both HTTPS certificates with temporary storage.

**Damaged update.** If the new supervisor detects a corrupt committed package or cannot mount it, it sets the package aside and starts its own dashboard with the existing data. Check the reported version, free space and paired devices before installing a verified package again. This requires an intact supervisor and a working data volume. Damage to the initial stable image on an original v1.2.0 loader can prevent the supervisor from starting. Keep the [hardware recovery archive](../docs/restore.md#find-the-right-backup).

**Physical tests on Bridge-MT V1.1.** The dashboard installed a signed local `.sbu` from v1.2.0 to a v1.2.1 development build. The bridge booted the expected build and passed startup validation. The HTTPS identity matched, persistent storage mounted and Zigbee2MQTT 2.14.4 and MQTT resumed. A [separate Ethernet update](sensors.md#build-and-verification) preserved a Zigbee button pairing. The [remaining tests](../docs/roadmap.md#installation-updates-and-access) include GitHub delivery, skipped releases, cold starts and physical rollback.

## Signed GitHub updates

**Check for updates** and [automatic updates](#automatic-updates) read up to 30 public [releases](https://github.com/Hykario/SolioBridge/releases) and examine up to five eligible stable SBU headers. A service check can also use the current system release if it contains a newer compatible Zigbee2MQTT. The bridge verifies the Ed25519 signature, board, SDK, kernel, API and selected versions. It streams the asset directly from GitHub and stores only the selected section. No credentials, device identity or private archive are sent. Synchronize the clock first. A [GitHub rate limit](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) pauses checks across all sessions until the displayed retry time.

### Preparing a package

For stable dashboard releases, test against the original v1.2.0 loader as well as the [current loader](boot-update.cjs). The [verifier](app-update.cjs) requires the original signing key, SBU format 2, app API 2 and the same board, SDK and kernel. Keep the system image within 80 MiB and the separate Zigbee archive within 48 MiB compressed and 80 MiB unpacked. Check that the release can open existing data even when users skip versions. Test failed startup and rollback with the same data.

Use Node.js 24 and Linux with Python 3.12+ and squashfs-tools, or Windows with those Linux tools in the default WSL distribution. [Build the Matter worker](sensors.md#build-and-verification) with npm before transferring the inputs to the offline signer. The [packager](../ci/sign-update.cjs) verifies the pinned worker, public root and desktop assets. The [runtime builder](../ci/runtime.py) combines the same inputs into a key-free system SquashFS and a separate ARM64 service archive containing `node_modules` and `bridge-zigbee.cjs`. The signed header binds all six sections and both Zigbee versions. When updating dependencies, rebuild the pinned root, review the [coordinator guard](bridge-zigbee.cjs) and test existing networks before signing.

Maintainers should keep the matching private key offline and retain an encrypted recovery copy. Advance the firmware policy tag for each package. The installer has its own version. Follow the [source distribution requirements](../licensing/README.md#preparing-a-release), then run the [packager](../ci/prepare_release.py) from a clean, reviewed checkout. For a protected key store, pass `-` and supply the PEM on standard input.

```sh
python -B ci/prepare_release.py v1.2.0 /offline/soliobridge.pem
```

Review the seven output files under `dev/work/linux/release/v1.2.0/` and attach them together to the matching GitHub tag. The [signer](../ci/sign-update.cjs) signs the board-specific manifest including the source archive’s size and SHA-256. The signed `.sbu`, desktop installers and third-party source bundle have separate entries in `SHA256SUMS`. Never sign or publish a personalized image.

On the trusted PC, use the tool from the **currently installed release** to verify the published source manifest and download the exact signed archive to a new file.

```sh
node linux/updates.cjs download SolioBridge-BridgeMT-V1.1.json NEW.tar.gz
```

Only after verification succeeds, extract the sources to a fresh directory. For a running installation with system updates, install the signed `.sbu` through the [dashboard](#dashboard-updates). Reserve the [personalized hardware procedure](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) for work on the installed root itself.

If a write is interrupted, keep the **latest attempted** private archive and both original stock captures. Follow [stock recovery](README.md#write-or-restore-p6) before another installation. [Offline tests](../tests/test_updates.cjs) cover signatures, compatibility, version ordering, payload integrity and overwrite refusal. The [hardware test record](../docs/usb-flash.md#firmware-readiness-check) distinguishes the physical upgrade from the simulated mid-write interruption.

# SolioBridge installation and hardware tests on Bridge-MT V1.1

[Desktop installer](install.md) · [Ethernet upgrade](#updating-p6-with-a-personalized-ethernet-build) · [Restore SONOFF](restore.md#restore-sonoff) · [UART wiring](#confirmed-u-boot-console-access) · [Partition map](#live-storage-inspection)

## Firmware readiness check

The physical Bridge-MT V1.1 running SONOFF V1.1.0, SDK 197, booted the custom XZ SquashFS from the start of p6. The installer uses UART and wired Ethernet. **Leave the FLASH jumper open.** Preserve IPL, IPL_CUST, TF-A, OP-TEE, U-Boot, the signed kernel on p5 and the factory filesystem on p7. Recovery depends on them.

Compatibility depends on the Bridge-MT U-Boot banner, exact boot command and arguments, authenticated Linux `6.1.111-rt42`, [480 MiB partition map](#live-storage-inspection), working p7 recovery and a complete [radio file set](#updating-p6-with-a-personalized-ethernet-build). The SDK build number and SONOFF version may vary. The installer bounds both nested kernel images by the bootloader read size, checks both header and payload CRCs and requires the 288-byte trailer. It reads the stock SquashFS length from p6 and limits extraction to that filesystem.

### Personalized loader upgrade to v1.2.1-beta.2

On Bridge-MT V1.1 with the SONOFF V1.3.0 archive, the [personalized upgrade](#updating-p6-with-a-personalized-ethernet-build) retained both factory MAC addresses and the HTTPS identity. The physical RAM trial passed dashboard sign-in, local MQTT, Zigbee2MQTT setup and sign-out with p6 and p8 unmounted. The authenticated kernel then started factory p7 read-only. The p5 and p7 checksums matched the original captures. The [stock recovery rehearsal](../linux/README.md#write-or-restore-p6) verified all 11 changed p8 extents without writing.

One host read differed by a byte after a snapshot had passed verification. The upgrade stopped before writing. A direct disk read matched the manifest, but the cause remained unknown. The repeat installation check used a fresh capture. Three accepted captures of unmounted p8 matched the live partition and their manifests on both direct and cached reads. Two independent disk plans agreed.

The v1.2.1-beta.2 image included 118,784 bytes of zero padding to cover the previous v1.2.0 loader’s entire 51,703,808-byte write. The installer replaced 12,623 blocks of 4,096 bytes at the start of p6. The SHA-256 readback matched all 503,316,480 bytes, including unchanged p7 and p8.

After an authenticated restart the installed build reported persistent p8, Zigbee2MQTT **Running** and MQTT **External**. At 34, 57 and 101 seconds uptime, the HTTP redirect, original HTTPS certificate, access checks and existing sign-in forms passed on the dashboard and Zigbee2MQTT. These checks did not exercise the external broker or paired devices.

With **Allow root login** enabled, Windows OpenSSH verified the host fingerprint against the authenticated dashboard and used the same Ed25519 key for both accounts. Password fallback and the SSH agent were disabled. The two sessions reported `solio` (UID 2200) and `root` (UID 0), each with the expected build ID.

### Live dashboard checks on v1.2.1

The installed development build on Bridge-MT V1.1 used Ethernet, the built-in MG24 and an external MQTT broker. Zigbee2MQTT 2.14.4 stayed online with joining closed. The coordinator and all 59 device IDs matched the saved Zigbee2MQTT database. In six minutes, 12 devices sent 73 fresh MQTT reports. The other devices were not individually verified.

- **Diagnostics** — The downloaded software ID matched the verified image. Node.js v24.24.0, Zigbee2MQTT, persistent p8, 217 MiB free, 39 °C and zero automatic restarts agreed with the build and live readings. The report listed the local broker as **Off**. The external broker accepted **Test connection**.
- **Activity** — All 120 exported events contained only a time, source and category. They were classified as Zigbee2MQTT activity. All 80 timestamps shared with the later dashboard sample matched. In 120 live rows the local times were exactly one hour ahead of the embedded UTC times, as expected for Europe/Berlin in winter.
- **Recovery guidance** — Brave at 320 and 1,280 CSS pixels displayed the English and German backup requirements, four Zigbee2MQTT filenames and physical reset instructions without horizontal overflow. A file containing only `{` and a malformed `.sbu` produced localized errors before submission. No backup, restore, reset or installation ran. **Check GitHub Releases** found no newer compatible stable release.

The [offline dashboard test](../tests/test_network_dashboard.py) covers the missing-configuration recovery path and the German response during update validation. Neither condition was forced on the running gateway.

### Offline stock firmware tests

The Windows builder produced personalized images and verified recovery archives for V1.1.0, V1.2.0 and V1.3.0. The Linux tools checked the disk plans and staged the radio files for all three. For the two newer versions, the tests overlaid the [stock OTA p6 images](software.md#v120-package-observed-on-v11) on temporary copies of the V1.1.0 captures. The boot chain, p7 and p8 came from those captures.

| Stock p6 version | SquashFS bytes used | Verified radio files |
| --- | ---: | ---: |
| V1.1.0 | 81,089,774 | 18 |
| V1.2.0 | 83,620,390 | 19 |
| V1.3.0 | 86,507,874 | 19, identical to V1.2.0 |

**Operator confirmations on Bridge-MT V1.1.** The operator confirmed compatibility with SONOFF V1.2.0 and V1.3.0. A separate [V1.3.0 Zigbee database check](software.md#serial-compatibility) used physical hardware. Full installation and SONOFF restore results were not recorded separately for each version. The operator also confirmed [SSH access](../linux/README.md#ssh-access) on an installed bridge. P-384 sign-in was verified separately in [ARM64 QEMU](../tests/README.md#ssh-in-arm64-qemu).

### Physical tests on stock V1.1.0, SDK build 197

These observations apply to the tested builds and board revision. Recheck a new build in RAM before installing it.

| Check | Observed result |
| --- | --- |
| Maintenance and recovery | The signed kernel mounted p6 (179:6) or p7 (179:7) read-only with `/bin/sh` as PID 1. Ethernet worked with p6 and p8 unmounted. |
| RAM trial | UART verified SHA-256 on the received file and zram. The public 42,291,200-byte image reached setup. The private image passed the browser checks with temporary data. An isolated rebuild with the same access files matched byte for byte. |
| Browser entry | Chromium followed the HTTP 308 redirect to the wired IP on HTTPS 443. The dashboard and Zigbee2MQTT on 8080 shared one login. Port 80 refused a login POST. In the RAM trial the web process reported UID and GID 65534 with no effective capabilities. |
| Installation | The personalized image occupied 12,196 blocks of 4,096 bytes from LBA 60,559 (49,954,816 bytes). The 503,316,480-byte readback matched the expected disk SHA-256 including the unchanged live p8 snapshot before startup. |
| Installed services | U-Boot authenticated Linux 6.1.111-rt42. Chromium verified sign-in, all five dashboard tabs, local MQTT, Zigbee2MQTT 2.14.4 Home and Devices navigation, and sign-out. Both services rejected anonymous data requests. |
| Persistent storage | The installed build reported `storage: p8`. The dashboard export matched the pre-upgrade settings. A physical tap approved one browser for first-password setup. Both web apps shared the login. |
| Data verification | After an orderly shutdown the verified p8 snapshot passed `e2fsck -fn` on a private copy. It contained the gateway settings, native Zigbee2MQTT YAML, coordinator backup and Mosquitto database. The native and factory backups agreed on the coordinator, channel, network IDs and network key. The saved WPA2 profile was owned by root with mode `0600` and contained a derived key. |
| Radio | The [MG24](software.md#serial-compatibility) reported EZSP 14 and EmberZNet 8.0.2 build 397. Zigbee2MQTT resumed the matching factory network without onboarding. The browser received live WebSocket state, coordinator and device information with joining closed. A separate offline test used copies of this unit’s factory records in a fresh directory. Zigbee2MQTT accepted the generated settings without onboarding. |
| Zigbee smart button | The operator confirmed that the paired button worked. With operation mode set to `event`, Zigbee2MQTT showed a `single` action on press, 100% battery and a link quality reading of 180 LQI. |
| Wi-Fi and Bluetooth | The [AIC8800D80 trial](software.md#wi-fi-and-bluetooth) verified setup DHCP and HTTPS access. Chromium at 390 pixels verified automatic Wi-Fi scanning and submitted a temporary profile. Setup rejected backup and radio power requests. The installed Network page switched Wi-Fi off and back on, found five networks and returned nine BLE devices after enabling Bluetooth. |
| IPv4 | In RAM, leaving an Ethernet trial unconfirmed restored DHCP after 90 seconds. On the installed build, mobile Chromium applied and confirmed static IPv4 independently on each interface using its existing lease address, then restored and confirmed DHCP on both. Simulated tests cover conflicting addresses and a boot with both profiles static. |
| Reconnection | Both MACs matched the private archive before and after an orderly restart. The password, DHCP leases, Wi-Fi profile, Bluetooth setting and standalone Zigbee2MQTT state survived. During post-boot checks one login returned a wait page and one Wi-Fi navigation failed. Three subsequent Wi-Fi browser runs passed, as did 24 fresh HTTP redirects and certificate-pinned sign-in page loads on each interface. The transient failures remain unexplained. |
| Panel | [Physical button, RGB and speaker trials](software.md#peripheral-support-on-the-stock-kernel) passed. The installed gateway logged a tap and a three-second hold. The hold turned off the light and the System page restored green. Browser controls cycled colors and played a tone. Chromium checked layouts at 380 and 1,280 pixels. |
| [Physical factory reset](../linux/README.md#physical-factory-reset) | The operator confirmed that factory reset worked on the bridge. Separate results for cancellation, interrupted reset cleanup, rejection of old credentials and Zigbee network resumption were not recorded. |

The [UART launcher](../linux/bridge_trial.py) changes the console and init for one boot. Recovery selects p7. Leave the saved U-Boot environment intact.

**If preparation stops just after the read-only recovery boot**, check the last completed step before cycling power. In one pre-write stop, procfs was mounted, the console log level was 3 and sysfs had yet to mount. The exact cause of the missing response was unconfirmed. Both launchers now require a fresh read-only reply confirming PID 1, procfs, the console level, the read-only root and unmounted data partition before preparing RAM. They never replay a write to recover a missing reply.

On V1.1 the corrected Windows installer completed a fresh stock-to-SolioBridge installation with a 50,081,792-byte p6 image, verified all 503,316,480 bytes and observed the authenticated kernel boot, persistent p8, running gateway and local broker. At 114–126 seconds uptime, 12 fresh Ethernet redirects and 12 certificate-pinned page loads on **each** HTTPS port passed. This run exercised the installer fix and the existing dashboard. It did not exercise the new dashboard features or authenticated navigation.

**Personalized upgrade on V1.1.** The 50,647,040-byte build with the optional Matter runtime passed a RAM trial on the same board. Both factory MACs matched. Brave opened the signed-in dashboard, the local MQTT test passed and Zigbee2MQTT opened onboarding on port 8080. The Wi-Fi scan showed separate WPA2 and WPA3 options for one mixed-mode network. The trial did not join it.

The recovery rehearsal checked two changed p8 extents. All three raw captures of unmounted p8 matched. After the power cycle, a disposable copy needed journal replay before it passed the read-only filesystem check. Keep the original raw image unchanged for disk comparisons. The database contained a coordinator and no paired devices before the write, so this run could not test paired-device resumption.

The upgrade replaced 12,365 blocks of 4,096 bytes at the start of p6. The SHA-256 of all 503,316,480 bytes matched the plan including the original p7 and unchanged live p8. The installed build reported persistent storage, running Zigbee2MQTT and local MQTT online. A wired mDNS query for `soliobridge.local` returned the expected address. At 33–42 seconds uptime, 12 redirects and 12 pinned sign-in loads on each HTTPS port passed. Both apps rejected anonymous data requests.

**Grouped dashboard on V1.1.** The 50,655,232-byte image replaced 12,367 blocks of p6. The complete disk readback matched the plan and all three snapshots of unmounted p8 agreed. In the RAM trial, Brave verified sidebar search, the four Zigbee2MQTT filenames under **Backup & restore**, disabled backup controls and the local MQTT connection test. After installation, the dashboard reported persistent data with backup and restore enabled. Reloading the trial's Zigbee2MQTT tab replaced onboarding with the running 2.14.4 frontend. **Restart bridge** was enabled. With the UART listener waiting for startup, confirming that button successfully started read-only p7 recovery without disconnecting USB-C power.

On the subsequent installed build, **Restart bridge** became available immediately after **Test connection** succeeded. After confirmation, Brave showed **Restarting bridge…** and UART verified a fresh recovery boot. The saved Zigbee2MQTT YAML, coordinator identity, network IDs, channel and key matched across the upgrade. The database held only the coordinator, so this check covered network resumption without paired devices.

The 50,663,424-byte image with the [chip sensor](software.md#hardware-budget) passed the physical RAM trial and full disk readback. Three captures of unmounted p8 agreed. After installation, Brave showed **36 °C** under **Diagnostics → Resources**, persistent data, an enabled restart button and the running standalone Zigbee2MQTT frontend. Both HTTPS sign-in pages linked the favicon and served the original 192 × 192 SolioBridge PNG. At 33–42 seconds uptime, wired mDNS, 12 redirects and 12 pinned sign-in loads on each HTTPS port passed.

The [rollback rehearsal](../linux/README.md#write-or-restore-p6) passed on the physical bridge both before installation and after p8 changed. It verified all four changed extents without writing. After returning from p7, the original MQTT topic and both browser interfaces passed a second check.

**1.0.0 upgrade and recovery tests on V1.1**

The 50,663,424-byte personalized Linux build retained the optional Matter runtime from the previous installation. The v1.0.0 Windows package excluded that runtime. In the physical RAM trial, the dashboard displayed **SolioBridge v1.0.0**, Mosquitto was online and the shared browser session opened Zigbee2MQTT onboarding. The unprivileged user read 36 °C from the chip. Both factory addresses and the HTTPS certificate matched the previous archive. The encrypted backup from the installed system validated against the original HTTPS key and contained a coordinator and one paired button. The read-only recovery rehearsal checked five changed p8 extents.

The physical upgrade replaced 12,369 blocks of 4,096 bytes at the start of p6. All three live p8 snapshots matched. The full 503,316,480-byte readback matched the planned disk including unchanged p7 and p8. After the authenticated kernel boot, the dashboard and Zigbee2MQTT presented the original certificate, storage was persistent and Zigbee2MQTT and Mosquitto were running.

On Ethernet, the installed dashboard reported 36 °C under **Diagnostics → Resources**. **Check GitHub Releases** completed with no newer compatible stable releases. Zigbee2MQTT listed one paired switch. Restoring the encrypted pre-upgrade backup on the same board restarted the gateway. A fresh frontend load showed the same switch with joining closed. A subsequent 50,667,520-byte build with the missing-sample display and temperature export passed the ARM64 virtual LAN check.

In a **file-only simulation** with the same two releases and a copy of the captured p8, the p6 write stopped after 25,329,664 bytes. A normal retry was rejected. Recovery from the latest archive restored the five p8 extents and the original p6 prefix. All 503,316,480 bytes matched both stock reads. This test did not interrupt power on the board.

**Physical stock restore**

The operator confirmed installation and SONOFF restoration on the physical bridge with the [standalone Windows installer](install.md), as well as successful recovery from an interrupted installation. The interruption point and power conditions were not recorded. The earlier WSL-based installer also passed installation and restoration. [Upgrades](#updating-p6-with-a-personalized-ethernet-build) use a separate manual procedure.

In a separate test after an orderly restart, the [Python recovery routines](../linux/bridge_flash.py) used p7 to save the unmounted p8. A separate copy passed `e2fsck -fn` and contained one paired device in the Zigbee2MQTT database. Recovery restored and verified four 16 MiB regions on p8 and the 49,954,816-byte prefix on p6. Before reboot, the SHA-256 of all 503,316,480 bytes matched the original stock capture. U-Boot authenticated the kernel. The bridge returned at a different DHCP address. Its Ethernet MAC matched the factory record bound to the stock capture, and `bridgemt.local` served the original SONOFF web app 2.6.0.12.

Paired device operation after recovery, recovery specifically from sudden power loss during a write and formation of a new Zigbee network remain unverified.

### Offline verification of the Windows firmware builder

The [native builder](../installer/src/builder.rs) rebuilt a private image from copies of a verified Bridge-MT V1.1 backup. The [offline rehearsal](../tests/README.md#desktop-installer-checks) checked the resulting recovery archive against both stock captures and the p8 identity. The image tests also compared the unchanged base files, permissions, symbolic links and console device.

Separately, a [Linux build](../firmware/prepare.sh) with the optional matter.js bundle measured 50,647,040 bytes. The offline upgrade plan accepted the previous installer release and both matching stock reads. The [ARM64 virtual LAN check](../tests/test_hardware_lan.py) booted the personalized root with temporary storage, checked MQTT and Zigbee2MQTT onboarding and verified both HTTPS ports against the archived certificate. The virtual machine had no physical radios or writable p8.

```sh
python -B tests/test_hardware_lan.py --private-release NEW --kernel dev/work/linux/out/stock-root-virt/Image
```

### Updating p6 with a personalized Ethernet build

**Already running SolioBridge v1.2.0 or later?** Use [Updates in the dashboard](../linux/recovery.md#dashboard-updates) over Ethernet or Wi-Fi. Leave p6 in place for signed system, development and Zigbee2MQTT updates. The procedure below is for first installation and hardware recovery.

Start with the [original stock backup](../linux/README.md#build-and-try-the-root-in-ram) for this same physical bridge. Keep that archive and all installed releases intact. On the [Linux build host](../firmware/README.md#requirements), substitute the actual values for these placeholders in commands run from the project root.

| Placeholder | Value |
| --- | --- |
| `STOCK` | Original backup folder with two matching stock disk captures and their checksum file. |
| `NEW` | A new folder such as `dev/local-backups/ethernet-01`. The script creates it and refuses to overwrite an existing folder. |
| `IP` | Intended private IPv4 address for the browser certificate. Reserve it on the router for the Ethernet MAC in `NEW/access/eth0`. The temporary recovery lease can differ. |
| `PORT` | Serial adapter on the UART host. Check the port assigned to the CH340 before connecting. |
| `CURRENT` | Archive of the installed personalized release with its matching `access/` directory. |

For a desktop installer backup, `STOCK` is the run's `stock/` subdirectory and `CURRENT` is its `release/` subdirectory containing both disk images. For a manually prepared upgrade, use the entire resulting `NEW` folder as `CURRENT` the next time.

For a **first installation**, run `python linux/bridge_macs.py --port PORT STOCK` after both stock reads have passed, before running `prepare.sh`. Power-cycle when prompted. The [reader](../linux/bridge_macs.py) boots p7 read-only, verifies the data volume, mounts p8 read-only without journal replay and runs the vendor address reader with its companion service. The command leaves p8 unmounted. Keep `STOCK/factory-macs.json` in the same private archive. It is bound to the verified stock digest.

First [build and verify the Matter worker](../linux/sensors.md#build-and-verification) with `python -B linux/matter/build.py` on a PC with Node.js 24 and npm. Use the same checkout for Linux or WSL packaging, or copy `dev/work/linux/matter/matter.mjs` to that path in the matching checkout.

Run `bash firmware/prepare.sh STOCK NEW IP`. For the same board at the same address, `bash firmware/prepare.sh STOCK NEW IP CURRENT` reuses the current access files. The [preparation script](../firmware/prepare.sh) verifies the worker and both stock reads, copies the captures to the new archive and checks the published bootstrap against its pinned SHA-256. It extracts the base, installs the gateway, Matter worker, dashboard and HTTPS code from this checkout, then repacks the XZ filesystem with [board-root.sh](../linux/board-root.sh). It checks the partition map, kernel CRCs and release before exiting. It never opens a serial port.

The [radio packer](../linux/radio-pack.py) adds the stock `aic_load_fw`, `aic8800_fdrv` and `aic_btusb` modules for Linux `6.1.111-rt42` and 15 (V1.1.0) or 16 (V1.2.0 and V1.3.0) files from `/lib/firmware/aic8800D80/`. It extracts only the [listed radio files](../linux/radio-pack.json) from p6 in `NEW/first.img` and checks each digest. Use the same board's original capture. The three modules match across all three releases. V1.2.0 changes ten firmware or configuration files and adds `fw_patch_8800d80_u02_ext1.bin`. A new set requires review of all files together before adding its hashes. Keep development kernel modules out of this build. The [Alpine packages](../firmware/README.md#requirements) supply only `hostapd`, `hostapd_cli` and `dnsmasq`.

[Provisioning](../linux/ethernet_access.py) creates a self-signed certificate valid for 365 days and uses the board’s factory Ethernet and Wi-Fi addresses. For upgrades pass `CURRENT` to preserve the installed addresses and HTTPS identity. Use `NEW/access/eth0` and `NEW/access/wlan0` for separate DHCP reservations. The private key, certificate, MAC addresses and fingerprint of the original p8 filesystem UUID go into `NEW/release/root.squashfs`. The administrator chooses a password on the bridge. The image contains no default password or password verifier.

**Keep the whole archive private, including `release/PRIVATE`, `release/PERSISTENT` and `transport/`.** The [RAM launcher](../linux/bridge_trial.py) allows only the pinned public base over a plain TCP connection. The host verifies the received image over UART. The [transfer module](../linux/bridge_transfer.py) then uses the TLS helper in that image to send the personalized filesystem and the original p6 bytes. Do not copy a personalized image into the public firmware folder.

#### Test, install and verify

1. On the UART host run `python linux/bridge_trial.py --port PORT --ethernet NEW`. Power-cycle only when prompted. The launcher boots the signed kernel with p7 read-only, loads the personalized root into RAM and starts it under chroot. This test leaves p8 unmounted. The provisioned MAC can change the lease after startup. Check `/health` on port 8082. Use the current eth0 address reported by the trial.
2. Verify the certificate and [create a temporary password](../linux/README.md#first-password). From the same subnet, run `python tests/test_ethernet.py IP --access NEW/access` using the actual lease. The browser test checks the HTTP redirect, HTTPS certificates, dashboard login, local MQTT, Zigbee2MQTT setup and sign-out. It leaves onboarding untouched. Wait for a pass before installing. The trial password disappears when the bridge restarts.
3. Rehearse the rollback with `python linux/bridge_flash.py --port PORT NEW --check-restore`. Rehearse the install and then run the write command from the matching row below. Each invocation requires its own power cycle **at the prompt**. Keep power connected during verification and writing.

| Current disk | Read-only install check | Write after checks pass |
| --- | --- | --- |
| Unchanged stock | `python linux/bridge_flash.py --port PORT NEW` | `python linux/bridge_flash.py --port PORT NEW --install` |
| Known custom release | `python linux/bridge_flash.py --port PORT NEW --previous CURRENT` | `python linux/bridge_flash.py --port PORT NEW --previous CURRENT --install` |

The physical test installed the basic root first, then upgraded it using the previous release as the starting state. The direct stock-to-Ethernet path uses the same disk checks and was exercised offline. The installer checks the complete current disk, writes only the new p6 prefix, verifies the entire disk against the expected result and reboots. Confirm `storage` is `p8` and `gateway` is `Running` in the health response. For the built-in coordinator with local MQTT, run `python tests/test_ethernet.py IP --access NEW/access --running`. See [browser access](../linux/README.md#browser-access-over-ethernet) for the URLs and certificate check.

**To return to stock**, use [Restore SONOFF](restore.md#restore-sonoff) with the latest attempted personalized release archive or follow the [recovery CLI procedure](../linux/README.md#write-or-restore-p6). Restoring stock also replaces the current contents of p8. Keep the saved p8 snapshot private.

When given `CURRENT`, `prepare.sh` verifies the installed image from that archive and pads a smaller new filesystem with zeros to cover the entire previous p6 write. It recalculates the new checksum and verifies the upgrade plan against both archives. This keeps the complete rollback range in the new archive. The installer still refuses shorter images. If that happens, rebuild in a fresh folder with the matching `CURRENT`. Never override a disk hash failure.

## Confirmed U-Boot console access

Use the [shield-side solder points and CH340 wiring diagram](hardware.md#shield-side). Verify 3.3 V logic compatibility in both directions. Connect GND to GND, TX1 to CH340 RXD and RX1 to CH340 TXD. Leave adapter supply pins disconnected and power the board over USB-C.

At 115200 baud, 8N1 with no flow control, the launcher sends one Space as soon as `In:    serial` appears. This interrupted the zero-second countdown on U-Boot 2021.10, SDK 197, and produced the `SigmaStar #` prompt. Ethernet became available under Linux. Let the launcher handle the console during installation.

### Secure Boot status

On V1.1, SDK 197, the UART log pairs each early `IMG_LOAD` filename and size with an `IMG_VERIFY` number and an authentication result. All four loads matched the corresponding p1 files in both stock captures. The numbers identify boot images, not partitions.

| Boot stage reporting success | Image number | File on p1 | Bytes |
| --- | ---: | --- | ---: |
| IPL | 1 | `IPL_CUST` | 24,704 |
| IPL_CUST | 2 | `TF_A` | 49,790 |
| IPL_CUST | 5 | `OPTEE` | 380,320 |
| IPL_CUST | 4 | `UBOOT` | 338,252 |

The [PCUPID boot guide](https://doc.comake.online/Pcupid_DLC173V2.3.3_disp_sigdoc_en/platform/BSP/partitionfile_en.html) describes Boot ROM validating IPL. This unit logged `OTP AUTH` during the later IPL_CUST check. That message alone does not establish how the ROM checked IPL or how the fuses are configured.

`printenv bootcmd bootcmdbp` showed that the saved command reads 0x5000 sectors (10 MiB) from p5 to `0x23000000`, calls `sigauth 23000000 0x21000000`, then `bootm 0x23000000`. The alternate `bootcmdbp` was undefined. On both normal and recovery boots, U-Boot reported successful RSA-2048 authentication of a 3,854,820-byte image before the separate checksum check. This size matches the inner kernel header and compressed payload, including the embedded Linux device tree. Acceptance of an unsigned kernel remains untested.

## Live storage inspection

U-Boot identified MSC 0 as LYXSD SD NAND on a four-bit, 48 MHz bus. Linux reported 983,040 sectors of 512 bytes each (480 MiB). Both disk captures confirmed these DOS partition entries.

| Partition | Size (MiB) | Start sector | Sector count | Type (hex) | Observed use |
| --- | ---: | ---: | ---: | --- | --- |
| p1 | 4.22 | 8649 | 8649 | 06 | FAT16 with `IPL`, `IPL_CUST`, `UBOOT`, `OPTEE` and `TF_A` |
| p2 | 0.47 | 17298 | 961 | 83 | All 492,032 bytes were `0xff` in both stock reads. Purpose unknown. Preserve. |
| p3 | 10.32 | 18259 | 21142 | 83 | Stock `/misc`. FirmwareFS metadata includes audio and boot logo settings. |
| p4 | 460.32 | 39401 | 942741 | 05 | Extended partition containing the logical partition chain for p5–p8 |
| p5 | 10.32 | 39417 | 21126 | 83 | Signed kernel and device tree |
| p6 | 128.09 | 60559 | 262337 | 83 | Normal root, read-only SquashFS |
| p7 | 24.39 | 322912 | 49956 | 83 | Factory recovery root, read-only SquashFS |
| p8 | 297.50 | 372884 | 609274 | 83 | ext4, stock `/data` and SolioBridge data in `/bridgemax/app` |

Count p5–p8 once when adding capacities. The p4 container adds no storage. The remaining 4.69 MiB outside p1–p3 and p5–p8 includes boot data, partition records and gaps.

Clearing p7 would leave p8 the same size and disable the [verified recovery path](../linux/recovery.md#standalone-recovery-candidate). In an offline copy of the partition table, removing p7 from the logical partition chain renumbered the data partition to p7. The [layout check](../linux/bridge_clone.py) rejected the changed link after p6. [Storage startup](../linux/bridge-storage.sh) requires p8.

**Preserve the extended partition chain.** The last sector of p8 is 982,157, which is 16 sectors beyond the last sector described by p4. Both are within the disk. Do not let a partition editor resize or repair this layout.

- **Before p1**, sector 632 contains U-Boot environment strings including `bootcmd` and `bootargs`. Keep the entire disk capture. Partition files alone omit this region.
- **p1** contains separate U-Boot and OP-TEE device trees. Offline decompilation found a four-bit, 48 MHz MMC0 configuration in U-Boot. Its power and card-detect pads are both `0xffff`, while Linux specifies PAD16 and PAD15. Do not copy the Linux power settings into a replacement loader without board measurements.
- **p5** contains two nested legacy images. Both header and payload CRCs passed. The outer payload spans 3,855,108 bytes. The ARM64 header at byte 64 reports 3,854,756 payload bytes, with load and entry addresses of `0x20200000`. XZ data begins at byte 128. Preserve the 288-byte trailer beginning with `SSTARSBT`. Its complete format is unverified.
- **V1.1.0 stock p6** uses SquashFS 4.0 with XZ, 128 KiB blocks, 6,180 inodes and 81,089,774 bytes used. The default boot arguments select `init=/linuxrc` and `console=null`.
- **V1.1.0 stock p7** matched across both disk captures. Its read-only recovery filesystem occupies 13,807,740 bytes and includes the [factory address tools](../linux/bridge_macs.py). The remaining 11,769,732 bytes contained only `0x00` and `0xff` padding. The recovery image's `/data` directory was empty. The [downloaded update cache](../linux/recovery.md#downloaded-ota-cache-on-p8) lives on p8.

### Partition 8

On this board p8 is **311,948,288 bytes**. The kernel reports device `259:0` for p8 and `179:6` for p6. The original ext4 filesystem has 304,636 blocks of 1,024 bytes with 191,960 free before provisioning. Journal replay and a read-only filesystem check passed on a disposable offline copy. A read-only inspection on the board must use `ro,noload` to avoid [journal replay](https://docs.kernel.org/6.1/admin-guide/ext4.html).

The [startup script](../linux/bridge-storage.sh) checks the board geometry and the volume identity recorded at build time. It keeps the original files under a root-only mount and exposes only the application subdirectory with `nodev,nosuid,noexec,noatime`. It never formats or resizes the volume. A normal p6 boot requires the expected volume. On a mount failure, use the p7 recovery console and check the archive, partition map and filesystem on a private copy.

### Backup and offline clone

Two independent [logical disk reads](../linux/bridge_backup.py) matched byte for byte at 503,316,480 bytes each. The [offline clone builder](../linux/bridge_clone.py) verified the partition map, p5 images and stock p6 superblock. It placed the new root at byte 31,006,208 in a separate file and checked that every byte outside the payload stayed unchanged.

An offline rollback test used the captured p8 from the reboot test. Applying the four changed extents from the original backup and then restoring the original p6 prefix reproduced the complete factory SHA-256. Keep both backups, the data snapshots and the clone private. See [backup coverage](software.md#what-is-backed-up).

## Physical board compatibility

All physical boots used the installed SONOFF kernel and device tree. The bridge unpacked and verified both unsigned [development images](../linux/README.md#bridge-mt-v11-hardware-profile) in RAM under that kernel.

### Stock device tree comparison

The inner p5 kernel payload decompressed to 12,306,944 bytes. Its 103,519-byte device tree starts at byte 11,919,760. This is the packaged tree before U-Boot changes. Keep the extracted tree private. After building the hardware probe, use `python3 linux/check_ram_tree.py --hardware --reference /path/to/reference.dtb` with device-tree-compiler.

| Area | Verified configuration |
| --- | --- |
| Memory | Boot reports `LX_MEM=0x1000000000,0x1FB00000` (507 MiB) and protects the top 5 MiB. The draft keeps the stock 2 MiB reservation at `0x1006800000` and an additional SDK 256 KiB TF-A reservation at `0x1006400000`. Ignore the packaged 1 GiB and `/dev/mtdblock0` defaults. |
| CPU and timers | The RAM draft matches the stock Cortex-A35 cores, PSCI, 6 MHz timer, 24 MHz oscillator and serial0 registers, interrupts and mux. |
| UART8 | The stock tree enables DMA and digital mux 10, with GPIOB_00/01 set to UART8 mode 2. The [coordinator answered on ttyS8](software.md#serial-compatibility). The PCB test pads remain unmapped. |

## SD controller and packaging review

The stock tree maps SDMMC0 to GPIOE_00 through GPIOE_05 (D1, D0, CLK, CMD, D3, D2) with fixed card presence. It assigns EMMC_RST to GPIOE_06 (PAD15) and EMMC_PWR to GPIOE_07 (PAD16). The boot log shows PAD16 switching to `SD_BOOT_MODE_1`. Power and reset polarity remain unverified. The [development tree](../linux/pcupid-storage.dtsi) assumes powered storage and leaves power control unassigned.

### PCUPID SDK review

DLC173 V2.3.3 (2025-09-18) ships Comake Pi D1 eMMC configurations. Its `sdmmc.ext4fs.tfa.partition.config` assumes 4 GiB, kernel on p2, writable root on p3 and customer data on p6. **Never apply that layout or a full factory upgrade to this board.**

The [offline build](../linux/README.md#dlc173-v233-offline-board-build) produced a 3,185,108-byte unsigned Linux 6.1.111-rt42 image with a 43,390-byte embedded tree. The decompressed image matched the SDK helpers' output. The 42,582,016-byte development SquashFS passed three boots with a separate QEMU kernel. These tests cover packaging and virtual startup only.

### Replacing the kernel on p5

**Keep the installed p5 intact.** Normal p6 startup and p7 recovery both load Linux from p5. The existing [RAM trial](../linux/bridge_trial.py) runs a different root filesystem under that same authenticated kernel.

The [hardware profile](../linux/README.md#bridge-mt-v11-hardware-profile) produced a 4,048,340-byte unsigned Linux 6.1.111-rt42 image for V1.1. Both CRCs, XZ decompression and the embedded 54,203-byte tree passed offline checks. It has one legacy header and no verified [boot authorization](#secure-boot-status). The [image check](../linux/dlc173-check.py) leaves 352 bytes in the 10 MiB read window for the stock outer header and trailer. It also checks that the ARM64 runtime extent at `0x20200000` ends by `0x21000000`, the second address in the stock authentication command.

The [tree check](../linux/check_ram_tree.py) verifies the original OP-TEE SMC interface, SPI 31 interrupt, pad tables, RIU timeout controller and PWM order. The kernel includes the pad initialization driver, zram, XZ SquashFS, TEE and OP-TEE. DLC173's PWM core allocates one number per controller as it probes. Keep channels 0 through 5 ahead of the [RGB channels](software.md#peripheral-support-on-the-stock-kernel) so the panel can find pwmchip6 through pwmchip8.

The three V1.1.0 AIC modules had matching version strings and resolvable symbols even when the SDK layouts of `wireless_dev`, `wiphy`, `mm_struct` and `vm_area_struct` differed. Enabling `CFG80211_WEXT`, `SWAP` and `KSM` aligned those layouts. This enables kernel support only. The probe activates no swap or page merging. Comparing DWARF from the stock modules and the rebuilt USB, wireless, network, Bluetooth and module loader objects found matching sizes, named member offsets and bitfield widths for 710 shared structures. The required symbols resolved in [startup order](../linux/bridge-hardware.sh). This static comparison cannot establish full binary compatibility or radio operation.

The [diskless build](../linux/hardware-ram.sh) excludes MMC, ATA, SCSI and USB storage, disables SD NAND and removes its eight pad entries. It embeds a small [initramfs](../linux/hardware-probe.sh) because the full gateway would overlap the compressed input at `0x23000000`. DLC173's `early_atags_to_fdt` replaces the embedded boot arguments when the loader supplies a command line. A supported RAM loader must preserve `console=ttyS0,115200n8 rdinit=/init LX_MEM=0x1000000000,0x1FB00000 cma=2M`. Neither development kernel has booted on this board.

**Physical RAM checks on V1.1, SDK 197.** U-Boot authenticated p5 and started p7 read-only. Complete p5 and p7 SHA-256 digests matched the stock archive. With p6 and p8 unmounted, all 76 selected live properties matched the stock DTB and the hardware tree. These covered CPUs, clocks, OP-TEE, UARTs, Ethernet, audio, USB, pins, PWM and SD. The diskless tree differed on two of those properties as intended, SD controller status and the padmux table.

The bridge received the images over the encrypted staging channel in tmpfs. For each, SHA-256 matched the host copy before and after XZ decompression and for the extracted DTB. The diskless image measured 4,762,308 bytes packed and 13,064,704 bytes expanded, with a 54,059-byte tree. Its ARM64 memory extent ended at `0x20ec0000`. The embedded initramfs matched the build, and its BusyBox ran natively and syntax-checked `/init`. After resetting zram and restarting normally, the original certificate, persistent storage, running gateway and local broker were confirmed.

**Virtual tests.** QEMU virt used four Cortex-A35 CPUs, 507 MiB RAM and `initcall_blacklist=sstar_init_late` because it lacks SigmaStar power registers. All virtual kernels used QEMU's device tree.

- The [diskless probe](../tests/test_hardware_probe.py) detected a missing network interface, then passed with a restricted virtio network and no disks. Both boots restarted as expected.
- A separate build with read-only virtio disks mounted the V1.1.0 capture's p6 and p7 as XZ SquashFS. It copied a 50,900,992-byte SolioBridge root into zram, matched the full SHA-256 readback, mounted it read-only and reset zram to zero capacity.
- A separate boot with the portable initramfs passed the Node.js, loopback MQTT and Zigbee2MQTT onboarding checks. The virtual tests exclude the physical boot chain, storage controller, trusted firmware and radios.

Before any p5 write on a spare bridge, verify all three requirements.

1. Demonstrate a recovery method that can restore the original p5 without booting it. The current [p7 procedure](../linux/README.md#write-or-restore-p6) restores p6 and p8 only. A complete backup alone cannot start that procedure.
2. Obtain a board-supported way to authenticate and boot a development kernel. Start in RAM with storage disabled. Verify the console, memory reservations and Ethernet before testing read-only storage access.
3. Verify both roots, zram transfers, the [factory address reader](../linux/bridge_macs.py), provisioned addresses and radio operation on physical hardware. Keep the existing flash and full readback checks.

Keep the [board-specific DDR initialization](https://doc.comake.online/Pcupid_DLC173V2.3.3_disp_sigdoc_en/platform/BSP/partitionfile_en.html) on p1. Changing p1 would additionally require a verified [independent loader](#usb-ram-boot-compatibility) for this DDR3 board.

### USB RAM boot compatibility

The tested IPL `cfffe2e` reported `BGA2 COMPAT DDR3 1866` and 512 MB, consistent with the [RAM marking](software.md#hardware-budget). All four BGA2 USB loaders in DLC173 V2.3.3 report DDR4 startup strings. The [PCUPID factory procedure](https://doc.comake.online/Pcupid_DLC173V2.3.3_disp_sigdoc_zh/customer/DispCam/EnvironmentSetup/burn_zh.html) requires compatible boot components. No matching Bridge-MT loader or blank-media recovery package has been verified.

## Confirmed USB-C update mode

On SDK 197, `ufu 0` with a USB-C data cable exposed **GCREADER UBOOT USB Device** (`1B20:0301`) on Windows. The console enabled 512-byte bulk IN and OUT endpoints. Only enumeration was tested.

**Never initialize, format or copy files to this 512-byte device.** In the SDK's `boot/cmd/sstar/ufu/f_firmware_update.c`, SCSI READ(10) returns 512 zero bytes and the capacity handler reports zeros. This interface cannot supply a disk backup. U-Boot did not list mass-storage export (`ums`).

With the shield facing up and Ethernet on the left, the [USB test pads](hardware.md#other-shield-side-markings) sit above the Ethernet socket. Look for DM and DP on the left, VBUS and GND on the right. The enumeration test used the USB-C socket.

## FLASH pad measurements

On the [component side](hardware.md#component-side), locate the empty switch footprint below SDO. Orient the FLSD chip to the left and FLASH lettering to the right. The measurements below call the upper-right silver pad A and the lower-left pad B.

On the [shield side](hardware.md#shield-side), orient the Ethernet socket to the left above the blue capacitor. The leftmost gold pad in the 3V3, 1V8 and CPU row is 3V3. The single FLASH pad below that row connects to B.

| Probe points | Resistance |
| --- | ---: |
| A (upper right) to GND | 0 Ω |
| B (lower left, nearest FLSD) to GND | 300 kΩ |
| A to B | 282 kΩ |
| B to SCK | ~300 kΩ |
| B to SDO | ~300 kΩ |
| B to shield-side 3V3 | 300 kΩ |
| B to shield-side FLASH test pad | 0 Ω |

The powered reading was steady at about 3.3 V, presumed B to GND with the jumper open. Startup coverage, resistance test power state and probe polarity were not recorded. The readings do not establish that B is safe to ground or identify its connection to the FLSD chip. **Leave the pads open.**

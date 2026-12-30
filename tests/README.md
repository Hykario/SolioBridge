# Testing SolioBridge

Run the following from the repository root. The offline suite uses synthetic disks, temporary files, mocked serial traffic and local fixtures. It never installs firmware. Use stable Rust with OpenSSL development libraries, Python 3.13 with OpenSSL PSK support, OpenSSL on `PATH` and Node.js 24. On Windows see [build requirements](../firmware/README.md#run-or-package-the-installer).

```sh
python -B linux/bridge_trial.py --verify-public firmware/root.squashfs
cargo test --locked --release --manifest-path installer/Cargo.toml
python -B tests/run_offline.py
python -B -m unittest discover -s ci -p 'test_*.py'
node --test tests/bridge-bluetooth.test.cjs tests/test_sensors.cjs tests/test_panel.cjs tests/test_quiet.cjs
node --test tests/test_ipv4.cjs tests/test_network.cjs tests/test_radio.cjs tests/test_ssh.cjs
node --test tests/test_system.cjs tests/test_updates.cjs tests/test_native_settings.cjs ci/test_sign_update.cjs
```

For a shorter report, add `--test-reporter=./tests/quiet.cjs` after `node --test`. It hides individual passes and keeps failures, skips, diagnostics and totals. Omit the flag for the full listing.

The [offline runner](run_offline.py) uses unittest discovery and runs the isolated clone, flash and p8 simulations in up to four worker processes. Use `--bridge` for the GitLab subset. To diagnose a failure serially, run `python -B -m unittest discover -s tests -v`.

Check the skip count on each platform. Shell tests need a POSIX shell and GNU utilities. For the Linux-only reset and synthetic p8 checks, use an unprivileged Linux or WSL account with e2fsprogs. Run `python3 -B tests/test_factory_reset.py` and `python3 -B tests/test_p8_cleanup.py`. Python discovery runs only the synthetic evidence tests in `test_network_hardware.py`.

| Area | Offline coverage |
| --- | --- |
| Network | Simulated static boot, address conflicts, DHCP recovery, stalled Wi-Fi control replies, WPA2/WPA3 profiles, mDNS name collisions, NTP status and daylight-saving transitions |
| Bluetooth and panel | Synthetic plain and encrypted BTHome advertisements, wrong keys and duplicate counters, MQTT mapping, Heart audio format and peak limits, short-tap IP speech, network selection, speaker volume, mute and visual setup and reset cues |
| System | Import of the installer’s encrypted JSON through the dashboard backup service, rejection of altered or mismatched networks, interrupted restore, diagnostic redaction, password changes and session revocation |
| Updates | Mocked GitHub releases, signed system and Zigbee2MQTT selection, bounded transfers, readback, trial data copies, skipped releases on the same base, rollback, retry and health checks |

## Browser and protocol tests

These tests run without a bridge. Install Python Playwright and its Chromium browser first. The HTTPS proxy test needs `ws` and the Zigbee test needs Zigbee2MQTT from the [lab app cache](../linux/README.md#zigbee2mqtt-gateway) in `dev/work/linux/app/node_modules/`. Without the cache the sensor suite skips its MQTT.js loopback case. Run the proxy and enrollment scripts one at a time because they bind the same loopback ports.

```sh
python -B tests/test_network_dashboard.py
node tests/test_ethernet_proxy.cjs
node tests/test_enrollment.cjs
node --test tests/test_zigbee.cjs
```

The Chromium dashboard fixture intercepts all requests. It exercises mobile and desktop navigation, English and German controls, Wi-Fi scan changes, local time settings, BTHome selection and session expiry. The Matter quick list tests cover 17 endpoints, search, filters, paging, rejected saves, keyboard focus and the QR and manual pairing display. It verifies that Overview icons and their backgrounds change with the theme. It checks restart availability, retries after a busy response, standalone MQTT saves and recovery guidance when Zigbee settings are missing. The loopback tests use temporary certificates to check login, access by local name, rejection of onboarding submissions and the Zigbee2MQTT WebSocket.

The [Zigbee tests](test_zigbee.cjs) check database import, saved settings and simulated Ember network mismatches against the pinned dependencies. The [Linux staging tests](test_factory_reset.py) exercise the shell copy separately, including empty and multi-record databases, file ownership checks and protection of existing data.

### SSH in ARM64 QEMU

After building the [ARM64 gateway lab](../linux/README.md#zigbee2mqtt-gateway) with `python linux/lab.py --z2m`, shut down the lab and install Paramiko 4 or 5 in your Python environment. Run `python -B tests/ssh_vm.py`. The test adds the bundled Dropbear executables and libraries to a temporary copy of the lab RAM filesystem, forwards a loopback-only port and uses ephemeral credentials. It checks password and key access, the host fingerprint, root rejection, network isolation and disconnect on disable. It does not access a physical bridge.

## Desktop installer checks

The offline suite checks the [license and source manifests](../licensing/README.md) against the public firmware and dependency locks. It tests stale inputs, reproducible source packaging and checksum failures using temporary files. For the full download and archive check, run `python -B licensing/sources.py`.

Run the desktop executable with `--check` to verify encrypted transfer support, write access and free space. Use `--verify-package FILE.sbu` to authenticate the package and verify all six sections. To check a private recovery archive, use `--verify-archive FOLDER`. All checks work offline without WSL, leave the serial port closed and return exit code zero on success.

For a cross-language test, run `python -B linux/matter/build.py` with Node.js 24 and npm. Set `SOLIO_TEST_PACKAGE` to an unused absolute directory in a private temporary location. Run `node ci/test-package.cjs`, then `cargo test --release --locked --manifest-path installer/Cargo.toml node_signed_package -- --ignored`. It checks a full public package with a disposable signing key, including the Matter worker's bytes and file mode. Production installers must reject that fixture. Creating the package requires Python 3.12+ and squashfs-tools on Linux or in the default WSL distribution.

With the same fixture, run `python -B tests/test_update_boot.py` using the [stock-root virtual kernel](../linux/README.md) at `dev/work/linux/out/stock-root-virt/Image` and QEMU for ARM64. The test uses an isolated virtio disk in place of zram and a temporary data tree. It checks readback, read-only mounts, dependency loading as nobody and database rollback. The [worker test](matter-worker.cjs) uses a private virtual Ethernet link and loopback Mosquitto. It starts the packaged Matter worker with 32 synthetic endpoints, exercises light and sensor reports, checks live and retained Zigbee button actions, and verifies that cancellation clears the manual and QR codes. No physical devices or external network are attached.

For an optional local rebuild, set `SOLIO_TEST_RUN` to a trusted installer folder containing `stock/` and `SOLIO_TEST_SBU` to a signed firmware file. Run the following from the repository root.

```sh
cargo test --locked --release --manifest-path installer/Cargo.toml offline_personalized_build -- --ignored
```

Set `SOLIO_TEST_VERSION` to the expected label, such as `V1.2.0`, to check detection. This test uses the installer’s built-in firmware builder, temporary copies and a test address. It compares both copies of `stock-version.txt` and verifies the published recovery archive. Keep the input private. To reproduce the public Wi-Fi tools and voice prompts, see [desktop installer assets](../docs/components.md#desktop-installer-assets).

To rehearse Windows recovery from an older backup, set `SOLIO_TEST_RUN` to that backup and `SOLIO_TEST_UPDATE` to a larger private release from the same bridge. To test [cache cleanup](../linux/recovery.md#downloaded-ota-cache-on-p8), also set `SOLIO_TEST_P8` to the post-cleanup `p8-*/data.img` with its adjacent `SHA256SUMS`. Run `cargo test --locked --release --manifest-path installer/Cargo.toml offline_larger_update_restore -- --ignored`. The test builds the updated disk in memory, checks rejection of a wrong identity and a change past the update, and applies the installer's p8 extent comparison. With a snapshot it also checks the volume identity, manifest and rejection of a one-byte p7 change. The restored disk must match the older backup’s full checksum. All input files stay untouched.

## Virtual devices

- For the [Bridge-MT kernel profile](../linux/README.md#bridge-mt-v11-hardware-profile), run `python3 -B tests/test_hardware_tree.py` with device-tree-compiler. After building both kernels, `python -B tests/test_hardware_probe.py` runs the embedded initramfs on QEMU virt with and without a virtual NIC. Neither test runs the physical board drivers.
- The [virtual lab](../linux/README.md#zigbee2mqtt-gateway) covers the gateway, MQTT, serial loopback and ARM64 boot. Use its disposable fixture for tests that change settings.
- Run `python -B linux/matter/build.py` with Node.js 24, npm and registry access or a populated cache. This [firmware build step](../linux/sensors.md#build-and-verification) runs `test_matter.mjs` on a simulated IP network and checks QR and manual commissioning, discovery of 64 endpoints, light and switch control, button events, sensor reports and stable endpoint numbers after restart. The [manager tests](test_sensors.cjs) separately exercise a 300-device Zigbee2MQTT inventory and multiple readings on one topic.
- Follow the [standalone recovery guide](../linux/recovery.md#standalone-recovery-candidate) to build the candidate and run `python -B tests/test_recovery_boot.py` with and without `--installed`. The default QEMU run boots from a separate disk with synthetic p7 empty. It checks that installation fails until p7 is restored, then tests replacement and rollback. The installed run boots directly from synthetic p7 and leaves it untouched. Neither run accesses hardware.

## Physical checks

Use the intended bridge and its own verified private archive. Reserve destructive tests for a spare unit. **Leave factory p7 intact.** Follow the [installation and verification procedure](../docs/usb-flash.md#test-install-and-verify) and keep the [hardware test record](../docs/usb-flash.md#firmware-readiness-check) separate from virtual results.

- Use the [opt-in network checks](../linux/network.md#opt-in-physical-checks) on a paired test bridge. They verify pinned access to both web apps, factory addresses, negotiated Wi-Fi security and device continuity. The operator controls the interruption. Testing SAE on a mixed router leaves WPA3-only reconnection unverified.
- For a [Zigbee backup and restore](../linux/README.md#backup-and-restore) check, confirm the original button produces a fresh `single` MQTT event after restoring on the same coordinator with pairing closed. A saved database alone cannot establish that the radio still communicates.
- Compare [BTHome sensor values and units](../linux/sensors.md) with MQTT after reboot. Use a physical controller for the [Matter pairing, control and capacity checks](../docs/roadmap.md#matter-hardware-checks-for-v121). Test speaker limits, mute and visual cues on the actual panel.
- See the [maintenance guide](../linux/recovery.md) before any p8 cleanup or personalized upgrade. Signed-release tests use temporary keys. They cannot authorize a production update.

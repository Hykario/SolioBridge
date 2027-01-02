# SolioBridge for ARM64 Linux

[Install on Windows or Linux x64](../docs/install.md) · [Restore SONOFF](../docs/restore.md#restore-sonoff) · [Storage and rollback](#write-or-restore-p6) · [Browser access](#browser-access-over-ethernet) · [Virtual lab](#zigbee2mqtt-gateway) · [Hardware reference](../docs/hardware.md)

## Installing on Bridge-MT V1.1

Already running SolioBridge v1.2.0 or later? Use [dashboard updates](recovery.md#dashboard-updates) over Ethernet or Wi-Fi. The UART steps below are for initial installation and hardware recovery.

This procedure keeps SONOFF's authenticated Linux 6.1.111-rt42 kernel and device tree on p5. It replaces only the start of p6 with an ARM64 Alpine system. The [measured V1.1 layout and boot settings](../docs/usb-flash.md#firmware-readiness-check) and a matching radio file set are required across stock releases. V1.1.0 was tested on hardware. V1.2.0 and V1.3.0 were tested offline. The p7 factory filesystem is the separate maintenance system.

Use the [bidirectional 3.3 V UART connections](../docs/usb-flash.md#confirmed-u-boot-console-access), reliable USB-C power and a trusted wired network with DHCP. Leave the FLASH pads open. Keep the CH340 (USB ID `1A86:7523`) attached to the PC across reboots. Close other serial tools. See [release prerequisites](../firmware/README.md#requirements) for host setup. Commands below run from the project root. Replace `PORT` with your CH340 port and `<leased-ip>` with the current DHCP address.

### Build and try the root in RAM

For a first installation use the [bundled image](../firmware/README.md) on an unchanged SONOFF system. Never take a new custom disk capture as a substitute for stock.

1. Run `python linux/bridge_trial.py --published --port PORT` and power-cycle the bridge **only when prompted**. The launcher waits for the U-Boot banner, checks the saved boot command, changes the console and init for one boot, and runs the unchanged kernel authentication and boot sequence. It never saves the environment.
2. The bridge receives the pinned public root on a temporary TCP listener. The launcher verifies SHA-256 over UART before mounting it from [zram](https://docs.kernel.org/admin-guide/blockdev/zram.html). The custom startup runs under chroot. Check `http://<leased-ip>:8082/health` for `bridge-mt-c405809beee0`, broker `Online` and gateway `Setup ready`. **Keep power connected for backup.**
3. Run `python linux/bridge_backup.py --published --port PORT <leased-ip>`. Each of the two 503,316,480-byte reads uses a separate TLS session with a fresh key sent over UART. Wait for successful exit after `Partition map and both kernel CRCs passed.` Keep the entire private folder, including both raw images, `stock-version.txt`, the checksum manifest and the exact tested root in `release/`. Keep a second private copy on separate storage.
4. To enable the dashboard and Zigbee2MQTT, continue with the [Ethernet build and RAM test](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build). Installing the basic root alone leaves both web apps on loopback.

### Write or restore p6

Start from [the installation table](../docs/usb-flash.md#test-install-and-verify). Use the archive covering the **latest attempted write** for `NEW`, even after interruption. Never mix boards. Keep the two original captures, `SHA256SUMS`, `release/`, `transport/` and `access/` together. The `PRIVATE` and `PERSISTENT` markers belong to the release. Preserve earlier archives separately.

**Power-cycle only at the UART prompt. Keep power connected during transfers, writes and verification.** The tools boot the signed kernel with the factory p7 filesystem read-only. The main partitions must be unmounted. A dry run ends in recovery. A successful write verifies the entire disk before restarting.

| Goal | Command from the repository root |
| --- | --- |
| Check both recovery payloads and preserved regions without writing | `python linux/bridge_flash.py --port PORT NEW --check-restore` |
| Restore the original SONOFF system and factory data | `python linux/bridge_flash.py --port PORT NEW --restore` |
| Create a private comparison image for a first install | `python linux/bridge_clone.py NEW/first.img NEW/second.img NEW/expected.raw --root NEW/release/root.squashfs` |

For persistent releases the installer captures live p8 under `NEW/p8-*/data.img` before an upgrade or rollback and verifies it against the unmounted partition. Future upgrades preserve those exact bytes. A first persistent installation requires p8 to match the original stock capture.

Radio builds include the Wi-Fi and Bluetooth drivers and firmware files in the p6 image. Recovery uses the archived release and original disk reads, so it works without fetching packages. Treat each p8 snapshot as sensitive. It can contain saved Wi-Fi credentials and Zigbee network keys. Disk recovery cannot restore the separate coordinator chip.

**Stock rollback replaces the bridge's current settings.** The [recovery tool](bridge_data.py) compares live p8 with stock and rehearses the changed extents before any write. The [p8 writer](p8-write.sh) handles at most 16 MiB at a time and verifies the old data, staged block and readback. Once p8 matches the stock backup, the [p6 writer](p6-write.sh) verifies every byte outside the replaced p6 prefix, restores the prefix and verifies the complete factory disk. A stopped recovery can be checked again from p7. Preserve the earliest pre-restore snapshot, since later captures may represent a partial restore. Never flash the comparison image or override a failed guard.

### Browser access over Ethernet

Use a browser on the same subnet. Try [soliobridge.local](https://soliobridge.local/), find the Ethernet MAC in your router’s leases or use [Read IP address](#light-button-and-speaker). HTTP on port 80 redirects to HTTPS on port 443. **Check the self-signed certificate’s SHA-256 fingerprint against `NEW/access/fingerprint.txt` before entering any password.** Stop if it differs. Upgrades keep the original certificate, so a new [local name](network.md#local-name) can trigger a name warning.

| URL | Function |
| --- | --- |
| `https://<ip>/` | SolioBridge settings, panel controls, MQTT test, storage status and logs |
| `https://<ip>/api/v1` | [Local JSON API](../docs/api.md) with a token from **Security → API tokens** |
| `https://<ip>:8080/` | Zigbee2MQTT frontend |
| `http://<ip>:8082/health` | Read-only Ethernet status. Never enter a password here. |

#### First password

On a fresh installation, after a factory reset or on a bridge without a saved administrator password, complete setup in one browser at one IP address. There is no default password. Creating the password leaves existing network and application settings in place.

1. Select **Start setup**. The light flashes blue and the speaker asks you to approve the browser.
2. Within **60 seconds**, tap the bridge button once. An approval tap lasts at least 40 ms and less than one second. Only approve a request you started. If the page says another browser is setting up the bridge, leave the button alone and wait for that request to expire.
3. The light flashes green and the page advances automatically. Within **five minutes** of the tap, enter a password of **15–128 characters** twice and select **Save and sign in**. Restart setup if either deadline expires.

The password works for both web apps. Use the same IP address or local name on both ports to share a session for up to 12 hours. Signing out or rebooting ends the session. A RAM trial loses its password and settings on reboot.

Under **Security → Administrator password**, select **Change**. Enter the current password and the new password twice. Changing it signs everyone out of both web apps. Choose **English** or **Deutsch** at sign-in or under **General**. The language is saved in this browser for this host. Voice prompts remain in English. Zigbee2MQTT has its own language setting.

#### CPU power

On an installed Bridge-MT, go to **Bridge → General → CPU power**. Choose a mode and select **Save**. All four cores share the same clock. While the gateway is running, changes take effect immediately.

The bridge uses 1,500 MHz during boot, gateway restarts and automatic retries. When Zigbee2MQTT reports **Running**, the bridge applies the saved mode. If you save a different mode during startup, the bridge uses your latest choice once the gateway is ready. A stopped gateway stays at 1,500 MHz.

| Mode | CPU frequency |
| --- | --- |
| **Performance** (default) | Fixed at 1,500 MHz |
| **Balanced** | Automatically adjusts from 600 to 1,500 MHz with load |
| **Power saving** | Automatically adjusts from 200 to 1,000 MHz with load |
| **Manual** | Fixed at the selected kernel-supported frequency. Very low speeds can slow the dashboard and bridge services. |

Balanced checks load every 100 ms and Power saving every 200 ms. The governor responds to the busiest core.

**General** and **Diagnostics** show the last minute of CPU activity. The graph refreshes every second. The blue line shows **Average frequency** in MHz on the left scale. The dashed green line shows **CPU load** across all four cores on the right scale. Both use the same sampling interval. Missing readings leave gaps.

**Current frequency** shows the kernel's clock setting at the latest sample. The bridge has 13 discrete settings. **Average frequency** weights each setting by the time spent there. For example, spending 90% of a second at 200 MHz and 10% at 1,000 MHz gives a 280 MHz average, even if the sample catches the 1,000 MHz boost.

At 200 MHz, sign-in can take over 12 seconds. The mode is stored with bridge preferences and is excluded from dashboard backups. A factory reset restores Performance. See the [physical scaling tests](../docs/software.md#cpu-frequency-scaling).

#### SSH access

SSH is off by default. On an installed bridge, open **Security → SSH access** over HTTPS from your local network. Turn on the switch to configure access. Port 22 stays closed until you select **Enable SSH**. The RAM trial and setup Wi-Fi do not offer SSH.

- **Set password** saves a separate 15–128 character SSH password. Changing the dashboard password does not change it.
- **Add key** accepts a name and one OpenSSH public key from a `.pub` file. The line must start with `ssh-ed25519` or `ecdsa-sha2-nistp384` (ECDSA NIST P-384). Keep the private key on your computer. You can authorize up to 12 keys in any combination and use a password alongside them.
- Select **Enable SSH** and copy the command, for example `ssh solio@soliobridge.local`. Compare the first connection’s Ed25519 fingerprint with **Verify the bridge fingerprint** before accepting it. Use the dashboard’s current IP if the local name does not resolve.
- **Allow root login** is off by default. Turn it on to connect with `ssh root@soliobridge.local`. **Everyone with the SSH password or any authorized key then has full control of the bridge.** Both accounts use the same credentials, including any you add later. The dashboard shows a copy button for each command.

The `solio` account stays unprivileged. Its isolated shell can inspect system files and processes but cannot connect to network services, including the bridge’s internal listeners. Its home directory is read-only. Use the session’s temporary `/tmp` for scratch files. Port forwarding is disabled. The bridge accepts up to four sessions and six connection attempts per minute, with a 15-minute idle timeout.

Changing root access, editing sign-in methods or switching off SSH ends active SSH sessions. Removing the last sign-in method turns off SSH and clears root access. Both switches, the password hash, public keys and unique SSH host key persist on p8 across reboots. They stay outside dashboard backups. A factory reset removes them. Verify the new host fingerprint after setting up again.

#### Finding settings

The dashboard opens on **Overview**. Use **Search settings** in the sidebar to filter the available pages. On small screens, open the menu first. With a keyboard, press `/` to focus search, `Enter` to open the first match or `Esc` to clear the search. In **Activity log**, filter events by time, source or message. Turn off **Live** to pause the display.

Under **Integrations**, the two pages below share a **Save & restart** button. Review both pages before saving. Saving applies both sets of changes together and preserves unrelated Zigbee2MQTT settings.

- In **Zigbee2MQTT**, switch **Home Assistant discovery** on or off. Expand **Advanced** to change the **Base topic** or **Serial port**. Select **Open Zigbee2MQTT** to pair and manage devices.
- In **MQTT broker**, leave **Local broker** on to use the bridge’s own broker. Turn it off to enter an external server and credentials. Use **Test connection** to check the broker.

The separate [SolioBridge on MQTT](../docs/api.md#mqtt-and-home-assistant) card applies immediately to the saved broker. Use it for bridge telemetry, Home Assistant update discovery and separate permissions for panel controls and maintenance. Turn off publishing before switching brokers.

On **Overview** or **Zigbee2MQTT**, switch Zigbee2MQTT off to stop it until the next boot. Switch it back on to start it sooner. **Restart** restarts just Zigbee2MQTT.

The **Restart bridge** power button restarts the entire installed bridge after confirmation. It closes both web sessions. Sign in again once the bridge is back. If the control is unavailable, the dashboard explains why.

#### Storage and Zigbee2MQTT

On the installed Ethernet build, [startup](bridge-storage.sh) checks the ext4 identity before mounting partition 8. The existing on-disk directory name is retained for upgrades. Only `/bridgemax/app` on p8 is exposed as `/data/app`. It holds the salted password hash, gateway and panel settings, native Zigbee2MQTT data and the Mosquitto database. Retained MQTT messages are checkpointed every 30 minutes and on orderly broker shutdown. A sudden power cut can lose recent changes. Browser sessions and logs are temporary. RAM trials never mount p8.

On the first installed boot or after reset, SolioBridge [imports the SONOFF database](../docs/software.md#serial-compatibility) and resumes the matching network on the built-in MG24. Existing SolioBridge data takes precedence on subsequent boots. On **Overview**, check that **Zigbee2MQTT** shows **Running** and **MQTT broker** shows **Online**. Open Zigbee2MQTT and check **Devices** for previous pairings. Joining stays closed until you choose **Permit join**. The broker listens on loopback only.

A RAM trial uses **Setup ready** for a read-only Zigbee2MQTT probe. It cannot access p8 or submit the setup form. Let the installer finish before using the dashboard.

On an installed bridge, Zigbee2MQTT starts directly. If it stops, check for `storage: p8` on the health page and open **Activity log**. Missing network settings or a coordinator mismatch require a matching backup. Keep the original installer archive and avoid changing the network key or channel.

The [web service](ethernet.cjs) binds each address separately and drops privileges to `nobody` before enabling HTTP and TLS handlers.

#### Backup and restore

1. On a persistent installation, close joining and wait for **Running**. Open **Backup & restore** from **Overview** or the sidebar. Expand **Backup contents** to check what the backup covers, then select **Download backup**. Zigbee2MQTT pauses while it saves a fresh coordinator backup and then restarts. Store the encrypted JSON privately alongside a separate copy of the complete installation archive.
2. On the same bridge with the original HTTPS key, select **Restore file**. Choose the saved JSON and select **Restore** to replace the gateway and Zigbee2MQTT data. Leave power connected. A changed administrator password does not invalidate the file.
3. Check that Zigbee2MQTT is **Running**, the broker is online and the paired devices are listed. With joining closed, press a previously paired button and verify a new action on its MQTT topic. Stop if the coordinator or network differs.

The [backup service](snapshot.cjs) includes the gateway configuration, including MQTT credentials, and the saved internal Ember network’s `configuration.yaml`, `coordinator_backup.json`, `database.db` and optional `state.json`. Before a network exists, the backup contains gateway settings alone. The maximum plaintext size is 4 MiB and the upload limit is 8 MiB. Keep a separate native backup for external device files, custom extensions or separate secrets. Administrator and SSH access, both [update schedules](recovery.md#automatic-updates), panel and network settings, Bluetooth keys, Matter data, broker messages and the MG24 chip itself are outside this export.

Restore checks the coordinator identity recorded on p8. A running network must also match the freshly saved network parameters. A missing identity after reset can prevent restore. The service stages the new files, saves the previous data to private `/data/app/before-restore.json` and records a durable intent before switching files. An interrupted commit resumes before services start on reboot. Treat p8 images as sensitive. They include unencrypted application data.

**Diagnostics → Resources** shows **Chip temperature** in °C. If the [SSD2355 sensor](../docs/software.md#hardware-budget) misses a reading, the card displays **Unavailable** and retries on the next refresh. The downloaded report includes the current reading as `chipTemperatureC` or `null` when unavailable. This measures the processor inside the bridge. Use a separate sensor for room temperature.

Expand **Gateway info** in **Diagnostics** for uptime, network settings, radio, broker status and restart counts. **Download diagnostics** gives software identifiers, service state and up to 120 categorized events. It excludes raw log lines, credentials, names and network addresses.

Open **Updates** for the bridge system or **Zigbee2MQTT** for the service alone. The **Zigbee2MQTT updates** card shows the installed version. Review the Zigbee2MQTT and zigbee-herdsman versions together before installing. MG24 firmware stays separate. Both [update options](recovery.md#dashboard-updates) accept a signed GitHub release or a signed local `.sbu` file. Each page has its own [automatic update schedule](recovery.md#automatic-updates) in the bridge’s local time. On v1.2.0, install the stable system release with [prerelease support](recovery.md#development-firmware) before trying a later beta or RC.

#### Browser tests

Complete password setup in the browser first. [The test](../tests/test_ethernet.py) checks the HTTP redirect, certificate pins and shared login. Enter the bridge password at the hidden prompt or add `--password-file PATH` for a private, single-line UTF-8 file outside Git. Use `--access NEW/access` for the device certificate. Add `--wifi` when testing a connected Wi-Fi address.

| State | Test |
| --- | --- |
| Running with the built-in radio and local MQTT | `python tests/test_ethernet.py IP --access NEW/access --running` requires a visible chip temperature reading and checks the panel, MQTT connection and live Zigbee2MQTT WebSocket, including the coordinator and closed pairing window. |
| RAM trial | `python tests/test_ethernet.py IP --access NEW/access` checks the read-only setup probe. |

### Wi-Fi and Bluetooth

Open **Network** for Ethernet and Wi-Fi, or **Bluetooth** for BLE sensors. Wi-Fi starts enabled and Bluetooth starts off. Changes take effect immediately. The installed build stores both switches and one Wi-Fi profile in root-only `/bridgemax/wireless.json` on p8. A dashboard export omits these settings. The file can contain a Wi-Fi key or SAE password. Protect p8 snapshots accordingly.

1. Leave Ethernet connected during initial configuration. Choose a Wi-Fi network from the list, enter its password and select **Connect**. Use **Other network** for a hidden SSID. The dashboard supports open, WPA2 Personal and WPA3 Personal profiles. On mixed networks choose **WPA3** and check the [negotiated security mode](network.md#wi-fi). WPA3-only operation needs separate hardware verification. Enterprise Wi-Fi is unavailable.
2. Read the Wi-Fi IPv4 address under **Network** or find the `soliobridge` DHCP client on your router. Both web apps use the same ports on Wi-Fi. Sign in at the Wi-Fi address before unplugging Ethernet.
3. **Forget network** removes the Wi-Fi profile. Forgetting or switching to a different SSID restores Wi-Fi addressing to DHCP. Updating the password for the same SSID preserves its IPv4 settings. Turning Wi-Fi off preserves the profile and disables both the client and setup network. Reconnect Ethernet to re-enable it.

**Without Ethernet** the bridge tries the saved network first. When Wi-Fi is enabled and no station address is available, the setup network becomes eligible after 35 seconds with a saved profile or 8 seconds without one. A wired link suppresses setup even if its DHCP server fails.

Join the open `SolioBridge-Setup-XXXX` network, stay connected if the phone reports no Internet and open `https://192.168.4.1/`. **Check the SHA-256 fingerprint against `NEW/access/fingerprint.txt` before entering any password.** The certificate is the same on every interface and can warn about a different address. [Create the first password](#first-password) or sign in. This page only allows Wi-Fi scanning and connection. The setup network supplies local DHCP without a router or DNS service. It closes when Ethernet returns or Wi-Fi obtains an address. Rejoin your router network and sign in at the bridge’s new IP.

If the fingerprint differs, stop before signing in. Check that the selected setup network is still connected and that the client has a `192.168.4.20` to `192.168.4.49` address. On a PC with multiple adapters, verify the route to `192.168.4.1` uses that Wi-Fi interface and check the fingerprint again.

Enable **Bluetooth** and select **Scan**. The five-second scan lists devices by signal strength, strongest first. Addresses identify unnamed devices and distinguish duplicate names. Follow the [sensor guide](sensors.md) to save BTHome devices, check MQTT readings or share devices with a Matter controller. For the local name, time zone and optional time server, see [network settings](network.md).

### IPv4 settings

Ethernet and Wi-Fi default to DHCP. For router reservations, use the separate MAC addresses in `NEW/access/eth0` and `NEW/access/wlan0`. When both links are up, Ethernet takes priority for the default route and DNS. Unplugging Ethernet removes its routes and DNS until it reconnects.

1. Open **Network** and expand **Network details** under Ethernet or Wi-Fi. Connect the cable or join a Wi-Fi network first. Change one interface at a time.
2. Select **Automatic (DHCP)** or **Static address**. For static, choose an unused host address outside the DHCP pool and the reserved `192.168.4.0/24` setup network. Use a prefix from 1 to 30 or a contiguous mask such as `255.255.255.0`. The optional gateway must be another host in the same subnet. Enter up to two IPv4 DNS servers separated by a comma or space.
3. Select **Apply**. Open the new address from the same subnet, verify the certificate and sign in again if prompted. For DHCP, check the router for the assigned address. Select **Keep these settings** within **90 seconds**. The target interface must have a working link and an assigned address.

Without confirmation the previous profile returns automatically. A DHCP server may assign a different address. If a saved static address fails its conflict check on boot or reconnection, the bridge shows **Temporary DHCP**. Apply and confirm DHCP to remove the conflicting profile. Confirmed settings live in root-only `/bridgemax/ipv4.json` on p8 and are excluded from the dashboard export.

### Light, button and speaker

Under **Lights & sound**, switch **Status light** on or off. Use **Test LED colors** to cycle red, green and blue. Green normally means running, amber indicates startup or setup, and red calls for checking the gateway and broker. To toggle the light on the device, hold its button for **two seconds** and release **before five seconds**.

Drag **Speaker volume** from 0% to 100% in 1% steps. At **0%**, all tones and voice prompts are silent, including setup and reset instructions. Follow the visual cues below. Raise the slider above zero to restore sound and enable **Play test tone**. The maximum uses the previously tested mixer setting of 463. Preferences persist on p8.

With **Read IP address** enabled, tap once for less than a second to hear the current IPv4 address digit by digit. Ethernet takes priority over Wi-Fi, then setup Wi-Fi. If no address is ready, the bridge says so. A pending browser approval or factory reset confirmation takes priority over the address.

### Physical factory reset

**Back up first.** Save the [encrypted dashboard backup](#backup-and-restore) and a native Zigbee2MQTT backup. Reset erases the bridge password, SSH settings and host key, gateway and panel preferences, Wi-Fi credentials, Bluetooth keys, Matter state, network and clock settings, Zigbee2MQTT files and local MQTT data. It preserves the installed firmware, certificate, hardware addresses, original SONOFF files and the state of the Zigbee coordinator chip. Restoring SONOFF requires the [separate rollback procedure](#write-or-restore-p6).

On a persistent installation, use the physical button even if you have forgotten the password. **Lights & sound → Factory reset** displays instructions only. If the saved administrator or gateway configuration is malformed, the manager keeps the button available and blocks login and enrollment. Restore a verified backup or use the procedure below.

1. Hold the button. At **five seconds** the light turns amber and the speaker asks you to keep holding. Release during this warning to cancel.
2. At **ten seconds** the light flashes red and the speaker asks you to release. Release before **25 seconds** of total hold time. Continuing to hold for 25 seconds cancels the reset.
3. As the red flashes slow down, wait at least **0.3 seconds**, then tap once for less than a second. Complete the tap within **15 seconds of releasing**. To cancel, let the timer expire without tapping.
4. On confirmation, the light turns red and the speaker announces the reset. Keep power connected through the reboot. Find the new DHCP address or join the setup network, then [create a new password](#first-password).

### Optional base rebuild from source

The bundled firmware works without this step. To build a development base, use a regular Linux account with Python 3.12+, Node.js, npm, bsdtar, GNU cpio, squashfs-tools with XZ and network access. The stock kernel supplies the drivers. The PCUPID development kernel and its SDK are separate.

The [board builder](board_assets.py) uses the [installer manifest](../installer/firmware.json) for personalized images. The public lab image uses [the lab file list](overlay.py) and adds [QEMU startup checks](board-selftest.sh). Keep those checks out of the personalized image.

When adding dashboard scripts or styles, register them in both the installer manifest and [dashboard.json](dashboard.json). The lab loads only shared files. Wi-Fi setup adds the network scripts. The authenticated dashboard on Ethernet or Wi-Fi also loads the management scripts. The [gateway tests](../tests/test_gateway.cjs) compare these lists with the HTML and signed application.

```bash
(cd linux && BSDTAR=bsdtar python3 -c 'from lab import build; build(z2m=True, portable=True)')
bash linux/board-root.sh --stock-root
(cd dev/work/linux/out/stock-root && sha256sum -c SHA256SUMS)
```

Omit `--published` from **both** the RAM trial and backup commands for this locally built base. The tools use `dev/work/linux/out/stock-root/root.squashfs`. The bundled release supplies the encrypted transfer helper for a different build. The first release predates the Ethernet changes, so a fresh source build will have a different hash. Optional QEMU coverage uses `python tests/test_hardware_lan.py --stock-root` with an XZ-capable root-test kernel.

## Zigbee2MQTT gateway

The QEMU lab uses a virtual disk and local ports. Its data and test controls are separate from physical firmware. Use Python 3.12+, Node.js 24, npm 10+, QEMU for AArch64 and bsdtar. Set `QEMU` and `BSDTAR` to the appropriate executable paths. Outputs and private SDK inputs stay under `dev/work/linux/`.

In the lab dashboard, **Network** configures virtual Ethernet and **Updates** shows the host commands for switching boot slots. Physical controls, wireless radios and bridge password settings are unavailable. **Backup & restore** exports the gateway settings in plain text, including the MQTT password. Keep this file private. Zigbee device data and network keys stay on the virtual disk.

| Task | Commands |
| --- | --- |
| Gateway | `python linux/lab.py --z2m` to build, `--reuse` to restart or `--rollback` to use the other slot. Open [dashboard](http://127.0.0.1:18081/) or [onboarding](http://127.0.0.1:18080/). |
| Disposable gateway tests | Start `python linux/lab.py --reuse --fixture`, run `python tests/test_dashboard.py` and `python tests/test_gateway.py`. Relaunch and run `python tests/test_gateway.py --after-reboot`. |
| Broker and serial | With the disposable fixture in TCP mode, run `node tests/test_recovery.cjs`, `python tests/test_load.py --seconds 120` and `python tests/test_broker_limit.py` separately. The serial loopback uses a pseudo-terminal. |
| Desktop installer | `cargo test --locked --release --manifest-path installer/Cargo.toml` tests the Rust workflow with simulated hardware. |
| Command line recovery and storage | `python -B -m unittest discover -s tests -p "test_bridge_*.py"` uses synthetic files. Shell tests need POSIX sh and GNU coreutils. |
| Reset and identity | Run `python3 -B tests/test_factory_reset.py` and `python3 -B tests/test_network_identity.py` on Linux or WSL with OpenSSL. These use temporary directories and a fake console. |
| Button, IPv4 and login | Run `node --test tests/test_panel.cjs tests/test_ipv4.cjs tests/test_radio.cjs tests/test_ethernet_proxy.cjs`. Then run `node tests/test_enrollment.cjs` separately. The two browser tests use the same local ports and require OpenSSL, Playwright and Chromium. |
| Zigbee defaults | After building the lab dependencies, run `node --test tests/test_zigbee.cjs` to check the pinned onboarding logic and simulate Ember startup without a coordinator. |
| HTTPS proxy | `node tests/test_ethernet_proxy.cjs` uses OpenSSL, installed app dependencies and a mock upstream on loopback. |
| Diskless ARM64 | `python linux/ram.py` checks the native binding, local MQTT and onboarding. `python linux/lab.py --interactive` starts the minimal shell. |
| Separate app bundle | See [standalone ARM64 app](standalone.md). |

The dashboard bundles [Inter](https://github.com/rsms/inter) under the [SIL Open Font License](Inter-LICENSE.txt).

## Bridge-MT V1.1 hardware profile

These unsigned development kernels are for offline checks. The [physical boot and recovery paths](../docs/usb-flash.md#replacing-the-kernel-on-p5) require SONOFF's authenticated kernel and tree on p5. Use a case-sensitive Linux filesystem, an ARM64 cross compiler, binutils, flex, bison, bc, OpenSSL and ELF headers, dtc, U-Boot tools, xz-utils and squashfs-tools.

1. Prepare authorized `linux-stable` and `sstar_common` clones in `dev/work/linux/sdk/D3-source`. [The builder](pcupid-build.sh) pins revisions. Run `python linux/ram.py`, then `bash linux/pcupid-build.sh --board-drivers` and `python linux/ram.py --board-drivers --reuse`.
2. Run `bash linux/board-root.sh`, `bash linux/pcupid-build.sh --root-test` and `python tests/test_board_root.py` for three virtual boots using a separate ext4 settings disk. Use `bash linux/pcupid-sd-check.sh ~/bridge-sd-check` with a dedicated copy of the configured driver tree for the SD experiment.
3. For the hardware profile use an isolated copy of the patched DLC173 kernel and a private V1.1 device tree. Never pass a vendor update package to the p6 installer.

```sh
cp -a ~/bridge-dlc173/kernel ~/bridge-hw
bash linux/hardware-build.sh ~/bridge-hw /path/to/reference.dtb
cp -a ~/bridge-hw ~/bridge-hw-ram
bash linux/hardware-ram.sh ~/bridge-hw-ram
python3 linux/check_ram_tree.py --hardware --reference /path/to/reference.dtb
```

The [first-boot probe](hardware-probe.sh) uses BusyBox and musl from the verified public root. The build in `dev/work/linux/out/hardware/ram/` has no MMC, ATA, SCSI or USB storage support. It checks CPU count, memory, zram, absence of disks and wired carrier, then restarts. On the board it also requires both UARTs, TEE and the RGB channel mapping. It starts no gateway or DHCP client.

To exercise the same initramfs on QEMU, build a separate kernel with the virtual machine's tree and a virtio NIC. The [probe test](../tests/test_hardware_probe.py) expects an Ethernet failure without a NIC and a successful check on an isolated virtual link. Both boots must restart. QEMU lacks SigmaStar power registers, so the test skips `sstar_init_late`.

```sh
cp -a ~/bridge-hw ~/bridge-hw-virt
(
    out=$PWD/dev/work/linux/out/hardware/virt-probe
    mkdir -p "$out"
    cd ~/bridge-hw-virt
    export ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu-
    scripts/config -d SSTAR_BUILTIN_DTB -d MMC -d ATA -d SCSI -d USB_STORAGE -d VIRTIO_BLK \
        -e VIRTIO_MENU -e VIRTIO_MMIO -e NET_CORE -e VIRTIO_NET
    make olddefconfig && make -j6 vmlinux &&
        aarch64-linux-gnu-objcopy -O binary -R .note -R .note.gnu.build-id -R .comment -S vmlinux "$out/Image"
)
python -B tests/test_hardware_probe.py
```

The full gateway uses a separate virtual LAN fixture. The optional AIC modules must be rebuilt against the current hardware kernel.

```sh
bash linux/hardware-aic.sh ~/bridge-hw
bash linux/board-root.sh --hardware
python tests/test_hardware_lan.py
python tests/test_hardware_lan.py --ram
python tests/test_board_root.py --hardware
```

Only test peripherals after verifying the driver, pin assignments and electrical limits. See the [roadmap](../docs/roadmap.md) and [board measurements](../docs/usb-flash.md#physical-board-compatibility).

## DLC173 V2.3.3 offline board build

Use the Linux 6.1.111 kernel tarball from the 2025-09-18 PCUPID SDK. Its SHA-256 is pinned in [dlc173-build.sh](dlc173-build.sh) to identify the reviewed source. Run as a non-root Linux user with the ARM64 cross compiler, device-tree-compiler, U-Boot tools, xz-utils and squashfs-tools. Use a fresh directory on a case-sensitive filesystem. First build the SD controller test above for its kernel configuration and the persistent root for its SquashFS.

```sh
bash linux/dlc173-build.sh /path/to/kernel-Pcupid_DLC173V2.3.3_2025_0918.tar.gz ~/bridge-dlc173
python3 linux/dlc173-check.py
```

For an incremental rebuild use `bash linux/pcupid-sd-check.sh ~/bridge-dlc173/kernel`. The build translates the SGS configuration to SSTAR, disables voltage control and writable debug clock controls, and embeds the separate Bridge-MT device tree. The SDK's default board name in the config does not select the embedded tree in this procedure.

With CPU frequency scaling disabled, the SDK clock driver still references `sstar_cpufreq_cpupll_round` from its optional library. The builder checks the source hash and removes the CPU rate-setting and rounding callbacks in the extracted copy. Clock rate reporting remains available.

The [offline checker](dlc173-check.py) compares the kernel, embedded tree, current startup scripts and existing SquashFS against the build artifacts and the stock read limits. It writes `dev/work/linux/out/dlc173-unsigned/offline-review.json`. The root remains under `board-root`. Keep the test data volume and SDK partition template off the device. See the [board compatibility notes](../docs/usb-flash.md#physical-board-compatibility).

### DLC173 diskless RAM test

After building the DLC173 kernel and the checksummed PCUPID driver profile with its RAM archive, use a fresh Linux scratch directory for the copy. Run the Python test on the QEMU host.

```sh
bash linux/dlc173-ram.sh ~/bridge-dlc173/kernel ~/bridge-dlc173-ram
python linux/ram.py --dlc173
```

The 57,182,720-byte ARM64 Image includes the gzip initramfs. QEMU supplies its own device tree, four virtual Cortex-A35 CPUs and 507 MiB RAM. It skips `sstar_init_late` because the virtual machine lacks the physical power registers. No external initrd, disk or NIC is attached. Linux 6.1.111-rt42 started Node, completed a loopback MQTT round trip and served the Zigbee2MQTT onboarding form before shutting down. This test excludes the dashboard, actual radio and physical boot path. The raw Image exceeds the stock 10 MiB read window and must stay out of p5.

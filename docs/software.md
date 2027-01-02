# SolioBridge hardware and software on Bridge-MT V1.1

The [tested installation](usb-flash.md#physical-tests-on-stock-v110-sdk-build-197) runs an ARM64 Alpine root on SONOFF's signed Linux 6.1.111-rt42 kernel. Before installation, the board ran stock firmware V1.1.0, SDK 197 and web application 2.6.0.12.

## Hardware budget

| Component | Evidence |
| --- | --- |
| SigmaStar SSD2355 | Four Cortex-A35 cores. Boot reported 1500 MHz and AArch64. The custom system ran ARM64 Node.js 24.24.0. |
| Chip temperature | The [SSD2355 product brief, page 2](https://www.sigmastarsemi.com/uploadfile/file/20250811/20250811020912_12136.pdf#page=2) lists an internal sensor. On V1.1 with the signed kernel, the unprivileged gateway account read `Temperature 36` and `Temperature 37` from `/sys/class/sstar/msys/TEMP_R` during a RAM trial. Values are whole °C for the chip. The standard `thermal_zone0/temp` file was absent. |
| Memory | The RAM chip is marked `QN3B256M16H-16A`. The [MES50H manual, section 2.2.3](https://www.meyesemi.com/upload/202506161424537.pdf#page=10) identifies the matching base part with suffix `:P` as 4 Gbit DDR3. Boot reported 512 MB DDR3 and U-Boot exposed 507 MiB. |
| Storage | Crystal Flash [FLSD04GHFLT](https://www.jlc-smt.com/lcsc/detail/C56204103.html), 4 Gbit SD NAND, LGA-8. The [logical disk](usb-flash.md#live-storage-inspection) holds 480 MiB. SD/SPI support does not establish a safe in-circuit reader connection. |
| Zigbee | MG24 coordinator on `/dev/ttyS8`. The [nearby RX and TX pads](hardware.md#component-side) are electrically unconfirmed. |

## Checking a live boot

Find the current Ethernet lease on the router using the archived MAC, or read the startup address over UART. The personalized build defaults to [soliobridge.local](../linux/network.md#local-name). On the trusted LAN run `python linux/check_lan_boot.py IP` with the wired IPv4 address. The [checker](../linux/check_lan_boot.py) verifies the wired address, matching build ID and increasing uptime in two HTTP health samples. With no health response it checks the stock web console. Omitting `IP` uses the stock hostname `bridgemt.local`.

RAM trials and installed builds expose the same health service. The current Ethernet build reports `temporary` during a trial and `p8` during normal startup. Confirm installation with a fresh boot. HTTP health checks cannot authenticate the device. Use the [HTTPS certificate check](../linux/README.md#browser-access-over-ethernet) before signing in.

## Serial compatibility

Give only one process access to the coordinator. Use the Ember adapter at 115200 baud with `serial.rtscts: false`. The stock service's initial options show XON and XOFF disabled, then the Ember ASH driver enables software flow control. This behavior appears in the V1.1.0 diagnostic logs `node/bridge/bridge.log` and `node/bridge/log.log`. The [TX1 boot console](hardware.md#ch340-listening-test) is a separate UART.

In the personalized RAM trial, with the gateway stopped, zigbee-herdsman 11.3.0 opened ttyS8 as the gateway user and negotiated EZSP 14. It read EmberZNet 8.0.2 build 397, matching stock zigbee-herdsman 10.0.7.

On the first persistent boot, [storage initialization](../linux/bridge-storage.sh) stages `coordinator_backup.json` and `nodeDatabase.db` from `/.bridge-cube/data` on p8 in private RAM. The [importer](../linux/bridge-zigbee.cjs) reads the network settings and coordinator identity from the EZSP 14 backup. It copies the complete database to `z2m/database.db` for zigbee-herdsman to read. A backup with an empty `devices` array can still have paired devices in the database. The importer leaves the SONOFF originals, existing SolioBridge databases and customized settings alone. An untouched setup template with no network can be replaced.

On a Bridge-MT V1.1 with a verified SONOFF V1.3.0 archive, the backup had zero exported device keys while the database held the coordinator and two end devices. An offline import preserved the database byte for byte. On the physical bridge, a manual restore of the generated configuration and database into SolioBridge v1.2.0 resumed EmberZNet 8.0.2 build 397. Zigbee2MQTT 2.14.4 listed both devices after two service restarts with joining closed. The encrypted export matched the original coordinator, channel, network IDs, key and both device addresses. This checked the restored data and radio startup. Automatic first boot was tested separately offline.

For adopted networks, the startup checks are tied to the exact zigbee-herdsman version (11.3.0 in the public v1.2.1 image). Each [signed Zigbee service update](../linux/recovery.md#dashboard-updates) carries its own matching startup checks. They reject a different MG24, missing network, network mismatch or channel change. If startup stops, check the board identity and restore the matching settings. Keep the existing database and coordinator backup. Before changing herdsman, recheck the Ember API and run `node --test tests/test_zigbee.cjs` with the project dependencies installed.

## Peripheral support on the stock kernel

The following checks used the actual V1.1 board with the signed kernel under p7, the Alpine tools in RAM and the unprivileged gateway account. The observer confirmed all three colors and both test tones.

| Peripheral | Verified interface |
| --- | --- |
| RGB status LED | [PWM setup](../linux/bridge-panel.sh) uses `pwmchip6` for red, `pwmchip8` for green and `pwmchip7` for blue. Each uses `pwm0`, normal polarity and a 100,000 ns period. The color trial used 25% duty. |
| Button | `gpio-keys` on `/dev/input/event0` emitted 24-byte ARM64 EV_KEY events with code 108. A press emitted 0 and release emitted 1. Ignore the initial release. Discover the device by name. |
| Speaker | [ALSA setup](../linux/bridge-speaker.sh) selects card 0, `ONLY_RIGHT`, DAC source `DMA`, mute off and raw volume 463 on both channels. The 200 ms, 48 kHz stereo test tone played on `hw:0,0`. |

The [System controls](../linux/README.md#light-button-and-speaker) allow explicit color and speaker tests. A tap never starts the color cycle. The [physical reset procedure](../linux/README.md#physical-factory-reset) uses a timed hold, release and separate confirmation tap. The [panel service](../linux/panel.cjs) checks the input timestamps and a monotonic timer. Reset does not enable Zigbee pairing.

The [Heart recordings](components.md#voice-recordings) use 48 kHz stereo PCM16 on the bridge, with peaks limited to 28,000 out of 32,768. The [panel](../linux/panel.cjs) checks the dashboard lease, interface address and carrier on a short tap. It streams the introduction, digits and separators to one playback process. The longest possible sequence is under 11 seconds. In a physical RAM trial on Bridge-MT V1.1, a short tap triggered 8.84 seconds of playback, matching the expected duration. The operator separately confirmed that the [speaker](../linux/README.md#light-button-and-speaker) worked on the installed bridge.

On V1.1, the Heart startup sample played at mixer setting 463 during a read-only maintenance boot. In a separate RAM trial with Ethernet connected, a tap produced about 8.8 seconds of ALSA playback for an eleven-digit IPv4 address, consistent with the 8.75 seconds of assembled audio. This timing check measures playback activity only.

Reset uses a durable request on the verified p8 volume. At boot, before binding the app directory or starting services, [storage initialization](../linux/bridge-storage.sh) clears SolioBridge data, recreates the private app directory and syncs before removing the request. An interrupted cleanup can run again. [Temporary-directory tests](../tests/test_factory_reset.py) cover interruption, scope and mount guards. [Panel tests](../tests/test_panel.cjs) cover hold and confirmation timing. [Browser tests](../tests/test_enrollment.cjs) cover ownership, password validation and sign-in after restart. These tests do not erase the physical bridge.

### Real-time clock and sensor inputs

On Bridge-MT V1.1 with the signed `6.1.111-rt42` kernel, the PCB photos show an eight-pin chip beside a crystal near the button, plus a `VRTC` pad and a 3.0 V, 2 F capacitor on the opposite side. The device tree declares `nxp,pcf8563` on I²C bus 2 at the 7-bit address `0x51`. No driver was bound and both `/sys/class/rtc` and the list of `/dev/rtc*` devices were empty.

Two SSH checks confirmed a working [PCF8563-compatible clock](https://www.nxp.com/products/PCF8563). Each check used three 16-byte reads from that address two seconds apart, without writing a register or setting the clock. A current-address read can start anywhere in the register sequence. The decoded time advanced from 17:41:57 through 17:41:59 to 17:42:01 while Linux UTC advanced from 17:41:39 to 17:41:43. The second check showed the same 18-second offset. The exact chip vendor, capacitor wiring and time retention after power loss remain unverified.

| Interface | Physical bridge observations |
| --- | --- |
| CPU | `/sys/class/sstar/msys/TEMP_R` reported 39–40 °C. Under `/sys/devices/system/cpu/cpu0/cpufreq/`, `scaling_cur_freq` reported 1,500,000 kHz. `/sys/bus/voltage/devices/cpu_power/voltage_current` showed a CPU frequency driver setpoint of 1,030 mV. The actual supply voltage remains unmeasured. |
| Audio | The V1.1 enclosure and PCB photos show a two-wire speaker connected to `SPK`. No microphone was identifiable on either side or in the lid. Both ALSA capture endpoints used `sstar-dummy-codec` and were closed during inspection. |
| Other buses | Four ES8326 audio entries and a GT911 touch controller entry had no bound I²C drivers. Both SPI devices used generic `spidev`. These entries alone cannot establish what is fitted. |

#### CPU frequency scaling

On V1.1, the signed `6.1.111-rt42` kernel's `sstar cpufreq` driver exposed one policy for CPUs 0–3. In `/sys/devices/system/cpu/cpufreq/policy0/`, `cpuinfo_max_freq` reported 1,500,000 kHz, matching the [SSD2355 reference board specification](https://doc.comake.online/Pcupid_DLC173V2.3.3_disp_sigdoc_zh/customer/DispCam/EnvironmentSetup/Comake_Pi_D1_zh.html). Higher operating points up to 1,800 MHz appear in the device tree but are unavailable on this bridge. [CPU power settings](../linux/README.md#cpu-power) use the kernel's available frequencies and cap requests at 1,500 MHz.

Performance uses `performance`, Manual uses `userspace`, and both automatic modes use [Linux ondemand](https://docs.kernel.org/6.1/admin-guide/pm/cpufreq.html#ondemand) with different ceilings. This governor selects the shared frequency using the busiest core's load. The kernel's `powersave` governor would request the minimum constantly.

With the beta.10 settings, Balanced reached 1,500 MHz and Power saving reached 1,000 MHz for all 30 samples during a single busy loop per mode. Both returned to 600 MHz between bursts, with occasional increases as background work ran. Performance ran at 1,500 MHz.

Manual held 1,200 MHz across controller recreation with the selection in memory. In a separate sweep, `cpuinfo_cur_freq` matched all 13 manual settings after 120 ms each, from 1,500 down to 400 MHz in 100 MHz steps, then 200 MHz. Both tests restored the original `userspace` policy at 1,500 MHz. They did not measure power consumption or test a cold boot.

After the signed Ethernet update from v1.2.2-beta.9 to beta.10, the 45,948,928-byte zram0 image matched the signed system digest. The installed bridge started in Performance. With Balanced subsequently saved on p8, the dashboard and kernel agreed on the 600–1,500 MHz range. Of 50 hardware frequency samples spaced 100 ms apart, 45 were at 600 MHz and the peak was 1,500 MHz. Persistence across a cold boot remains untested.

On beta.10, `ondemand/sampling_rate` was 10,000 µs. During a short Power saving observation before switching to Manual, the differences in `policy0/stats/time_in_state` for 600–1,000 MHz were 1,600, 12, 19, 1 and 29 ticks respectively. Thus 96% of that interval was at 600 MHz and under 2% at 1,000 MHz. That build sampled frequency separately from its 1.5-second, four-core CPU load average.

The [CPU sampler](../linux/cpu-metrics.cjs) reads the aggregate `/proc/stat` counters and `policy0/stats/time_in_state` once per second. It computes the average in MHz as the sum of each frequency in kHz times its elapsed ticks, divided by total elapsed ticks and 1,000. The separate `scaling_cur_freq` snapshot reports a kernel setting. Neither value measures oscillator drift. The manager keeps one minute in RAM for all viewers.

On V1.1 at Manual 200 MHz, beta.10 returned the wait page twice at the 12-second password deadline. Restarting Zigbee2MQTT after backup also encountered MG24 acknowledgement timeouts (`ERROR_EXCEEDED_MAXIMUM_ACK_TIMEOUT_COUNT`). With Manual 1,500 MHz selected temporarily, Zigbee2MQTT started and the signed beta.11 system update passed validation. The first gateway start after reboot also encountered an adapter disconnect at 1,500 MHz. The retry succeeded. Clock speed alone does not establish the cause. The 45,961,216-byte zram0 readback matched the signed image, and all 59 pairings matched the pre-update inventory.

After restoring Manual 200 MHz, persistent settings, `scaling_setspeed` and `scaling_cur_freq` agreed. Six consecutive HTTPS graph samples reported 200 MHz for both current and average frequency. Over a ten-second check the 200 MHz counter advanced by 1,007 ticks and every other counter stayed unchanged. Dashboard sign-in succeeded in 12.7 seconds with the extended password timeout. A reliable cold start at 200 MHz remains unverified.

With Power saving subsequently selected, the beta.11 graph reported one-second averages including 315, 431 and 501 MHz, as well as two full intervals at 1,000 MHz. This observation confirms that the graph shows intermediate averages on hardware. The workload was uncontrolled.

The [controller](../linux/cpu-power.cjs) sets the shared sampling interval after selecting `ondemand`. Balanced uses 100,000 µs. Power saving uses 200,000 µs and a 200 MHz minimum. To evaluate the change on hardware, compare time at each frequency and the change in `stats/total_trans` over equal idle and loaded intervals.

The startup policy introduced after beta.11 keeps the saved selection separate from the active governor. The radio supervisor starts in Performance. The manager signals readiness on the Zigbee2MQTT startup message, independently of MQTT connectivity. It requests Performance again before a scheduled stop or after a child exit. A periodic status check reconciles an independently restarted supervisor. To verify the handoff, save Manual 200 MHz, record the governor and `scaling_cur_freq` alongside gateway status during a restart, and repeat with Power saving. Check for 1,500 MHz during startup, the selected mode once Running and an unchanged saved preference. Repeat after a cold boot.

#### Analog input measurements

On the powered V1.1 bridge, all 29 Linux IIO voltage files returned data over SSH. Under `/sys/bus/iio/devices/`, `iio:device0` through `iio:device4` corresponded to ADCLP0–4 by `of_node`. The two `iio:adcmp*` devices exposed 22 and 2 channels. The device tree specified a 1,800 mV reference for each group and contained no named rail mapping.

The test temporarily set each idle device's `in_voltage_en` to 1, read `in_voltage*_raw` and multiplied by `in_voltage_scale` for nominal ADC input millivolts. The scales were 1.75953 mV/count for ADCLP and 0.43956 mV/count for ADCMP. With sampling disabled, ADCMP returned zeros while ADCLP still returned varying counts. Check the enable flags before interpreting readings.

| CPU frequency | Requested CPU voltage | ADCLP0 | ADCLP1 | ADCLP2 | ADCLP3 | ADCLP4 |
| --- | --- | --- | --- | --- | --- | --- |
| 1,500 MHz | 1,030 mV | 510 | 458 | 428 | 411 | 390 |
| 1,200 MHz | 930 mV | 475 | 433 | 412–413 | 400 | 382 |
| 1,000 and 900 MHz | 890 mV | 459 | 423 | 406 | 396 | 379 |

Values are median raw counts. Two 1,500 → 1,200 → 1,500 MHz cycles used 32 samples per step. A separate sweep used 25 per step, including 1,000 → 900 → 1,000 MHz at the same voltage request. The kernel selected voltages through its operating points. All five channels tracked the request. Common coupling could also explain this result. ADCLP0 had the largest change, from about 897 to 808 mV across the full sweep.

ADCMP0 channel 0 stayed near 816 mV. Channels 5 and 21 stayed at 4,094 of 4,095 counts, indistinguishable from saturation. Channels 1 and 6 were around 25 and 65 mV. The other ADCMP0 channels had medians below 6 mV, with occasional peaks around 65 mV on channel 12. Both ADCMP1 channels stayed at 15 counts (6.6 mV). The test ended at the original 1,500 MHz and 1,030 mV request with all seven enable flags back at zero.

No channel is verified as a direct rail or supercapacitor measurement. Establish the circuit and any divider ratio from a schematic or independent measurements at the [board test points](hardware.md#other-shield-side-markings) before assigning a voltage label. The bridge stayed powered throughout, so the test did not observe a supercapacitor discharge.

### Wi-Fi and Bluetooth

The V1.1 USB adapter enumerated as `a69c:8d80` and changed to `a69c:8d81` after firmware loading. The personalized build uses the original [AIC8800D80 modules and firmware](usb-flash.md#updating-p6-with-a-personalized-ethernet-build) for ARM64 Linux `6.1.111-rt42`. [Startup](../linux/bridge-hardware.sh) follows the V1.1.0 load order in `/etc/init.d/S36load_wifibt_modules`. Load `aic_load_fw.ko`, wait for the operational USB ID, then load `aic8800_fdrv.ko` and `aic_btusb.ko`. Check for `wlan0` and `hci0`.

In a physical RAM trial with p8 unmounted, the bridge scanned nearby Wi-Fi networks and found BLE devices in five-second BlueZ scans. With `eth0` administratively down and its DHCP client paused, a Windows Wi-Fi client joined the open channel 6 setup network, received a local address and used the [restricted HTTPS page](../linux/README.md#wi-fi-and-bluetooth). A nonexistent network produced a connection error and left setup accessible. Bringing Ethernet back removed `setup0`. The [Bridge-MT manual](https://support.sonoff.tech/bridge-mt-usermanual/) describes BTHome and eWeLink-Remote on stock firmware. A BLE scan alone does not decode those formats.

On the installed image, selecting a WPA2 personal network produced a separate Wi-Fi DHCP lease on the same subnet as Ethernet. The saved profile reconnected after an orderly reboot. Chromium verified the dashboard, authenticated Zigbee2MQTT WebSocket and local MQTT test at both addresses with the same pinned certificate. With the Ethernet cable physically unplugged, the wired address disappeared, Wi-Fi passed the same tests and the setup network stayed off.

The [SAE profile](../linux/network.md#wi-fi) passed an ARM64 supplicant configuration check. The operator confirmed WPA3 connection and reconnection for v1.0.0. The [network checks](../linux/network.md#opt-in-physical-checks) describe how to repeat the test. The [BTHome v2 decoder and Matter bridge](../linux/sensors.md#build-and-verification) passed simulated advertisement, messaging and commissioning checks. Physical BTHome readings and commissioning with a controller on the LAN still need verification.

On this V1.1 unit, SONOFF’s factory reader returned two distinct globally administered unicast MACs. Stock `S39network` assigns `sta_mac` to Ethernet, and `S36load_wifibt_modules` assigns `sap_mac` to Wi-Fi. The [factory reader](../linux/bridge_macs.py) uses the same mapping. This confirms factory provisioning, without establishing whether either address is burned into a chip.

The USB driver alone selected different station addresses across boots. [Startup](../linux/bridge-hardware.sh) passes the provisioned address to `aic8800_fdrv.ko` as `wifi_mac_addr` on each load. This is a runtime setting. It leaves adapter flash and eFuses untouched. Compare `NEW/access/wlan0` with `/sys/class/net/wlan0/address` during the RAM trial and with the router's DHCP table after installation. Keep the wired and Wi-Fi reservations separate.

## Stock Matter bridge

Offline inspection of the Bridge-MT V1.1 stock V1.1.0 p6 filesystem showed that `/etc/init.d/S99matter-bridge-app` launches `/usr/bin/matter-bridge-app`. This 10,402,512-byte ARM64 executable contains C++ `chip::` symbols, `connectedhomeip` source paths and eWeLink, Zigbee and BTHome topic patterns. These point to a vendor integration built on the [open-source Matter SDK](https://github.com/project-chip/connectedhomeip). The stock backend package manifest and module tree showed no dependency on [Luligu’s Matterbridge](https://github.com/Luligu/matterbridge). The stock executable size does not predict runtime memory use.

## Matter feasibility test

The [SolioBridge implementation](../linux/sensors.md#local-matter-bridge) uses matter.js directly and sets no fixed endpoint count limit. The firmware includes the worker and starts it only after a selection. See the [virtual and hardware results](../linux/sensors.md#build-and-verification) for the conditions tested. The measurements below apply only to a comparison with Matterbridge and its plugins. The [physical boot test](usb-flash.md#firmware-readiness-check) ran with Matter inactive.

On x86-64 Linux under WSL2 with Node.js 24.24.0, Matterbridge 3.11.9, the [Zigbee2MQTT plugin](https://github.com/Luligu/matterbridge-zigbee2mqtt) 3.4.0 and the [MQTT plugin](https://github.com/Luligu/matterbridge-mqtt) 1.0.3 used 139.9 MiB unpacked or 21.9 MiB as a standalone XZ SquashFS with 128 KiB blocks. Both figures exclude Node.js and writable data.

With the frontend enabled, an isolated Mosquitto 2.0.18 broker and ten simulated Zigbee switches advertised through retained MQTT messages, the Matterbridge process peaked at 329.0 MiB RSS and used 202.8 MiB after 45 seconds. With `--max-old-space-size=160 --max-semi-space-size=2 --optimize-for-size`, it peaked at 206.2 MiB and used 200.6 MiB after 45 seconds.

With 256 simulated switches, the same flags exhausted the JavaScript heap after 192–193 endpoints. The following runs used `max_inflight_messages 512` on the broker. The tuned runs varied only `--max-old-space-size` from the ten-switch flags.

| Node.js settings | Switch endpoints ready | Peak RSS | RSS at 60 s |
| --- | ---: | ---: | ---: |
| Default | 256 | 524.8 MiB | 327.0 MiB |
| Tuned, 224 MiB old space | 256 | 315.8 MiB | 303.0 MiB |
| Tuned, 256 MiB old space | 256 | 317.9 MiB | 305.3 MiB |

With the default broker limits, 118 of 256 initial state requests hit MQTT quotas in both the default and tuned 256 MiB runs. With the higher limit, the broker acknowledged all 256 requests in each completed run. The simulation excluded device replies, live Zigbee2MQTT and Matter controller pairing. The MQTT plugin reported a closed broadcast channel during shutdown.

## Stock firmware updates

On Bridge-MT V1.1 with stock V1.1.0, SDK 197, the local web console sends separate WebSocket actions for `sys.checkFirmware` and `sys.upgradeFirmware`. The stock backend checks the regional device service using the installed firmware version and device authentication. The service supplies a download URL and SHA-256 digest for an eligible release. Checking can start a background download. An upgrade request can queue installation while the download is still running.

For offline inspection, look in a verified p8 snapshot for `/.bridge/ota/downloaded/SStarOta.bin.gz`. The stock updater moves it to `/SStarOta.bin.gz` on p8 when staging installation. Keep the package private. Compare its SHA-256 with the recorded version digest, list the outer tar members and inspect the core offline. Never run a package script or the vendor installer on a live SolioBridge system. Two [different cache layouts](../linux/recovery.md#downloaded-ota-cache-on-p8) were observed on the same board. The larger package contains a p6 filesystem with `export CUBE_VERSION=1.3.0` in `/etc/profile`. Its 19 radio files match V1.2.0. The cached package identifies a download only. Read the profile on the captured p6 to identify the installed release.

### V1.2.0 package observed on V1.1

The original p8 capture and a later snapshot contained the same 98,022,215-byte package. Its SHA-256 matched the V1.2.0 download record. The only tar member was `SStarOta_core.bin.gz`. All three image records passed their container checksums. **This package contains no p1 bootloader or p5 kernel update.** Its stock p6 image would replace SolioBridge.

| Target | Image | Bytes | Expected selection by V1.1.0 |
| --- | --- | ---: | --- |
| p3 | `misc.fwfs` | 655,360 | Selected. Matches the corresponding stock bytes. |
| p6 | `rootfs.sqfs` | 83,623,936 | Selected. Includes the original three AIC modules for `6.1.111-rt42` and changed radio firmware files. |
| p7 | `rootfs_recovery.sqfs` | 14,331,904 | Skipped. Its mask is `0x2`. |

This is an offline interpretation of the V1.1.0 scripts and the [PCUPID OTA mask rules](https://doc.comake.online/Pcupid_DLC173V2.3.3_disp_sigdoc_en/customer/Common/Development/ota_en.html). The p6 `reboot_to_ota` script has the recovery write commented out. The p7 `S01recovery` script requests mask `0x1`, which matches p3 and p6. No physical OTA installation was performed. Check each release independently before drawing conclusions about [kernel updates](usb-flash.md#replacing-the-kernel-on-p5).

## What is backed up

Keep both matching stock reads and the complete archive from the latest attempted installation private. The [p7 recovery procedure](../linux/README.md#write-or-restore-p6) needs the original boot chain, p5 kernel and p7 filesystem. It restores p8 and the replaced part of p6. A factory reset or update offers no verified rollback to V1.1.0.

| Data | Coverage |
| --- | --- |
| Logical SD NAND | Two matching 503,316,480-byte images include all partitions and their tables. ROM, OTP and external chips are outside the captures. The untouched tail of p6 and the original files on p8 can still contain personal data. |
| Stock configuration | The web console's diagnostic archive contained no separate settings or pairing export. The stock logs reported zero joined devices. |
| Coordinator | The original p8 image contains `/.bridge-cube/data/coordinator_backup.json` and `nodeDatabase.db`. These private files contain network data. The separate MG24 firmware is outside the disk image. |
| Custom settings | Recovery captures the complete unmounted p8 before restoring stock. It includes the administrator password verifier, network credentials, BTHome keys, Matter state, broker database and application data. |
| Dashboard | The [encrypted backup](../linux/README.md#backup-and-restore) covers gateway settings and the saved native Zigbee2MQTT configuration, coordinator backup, database and state. Restore requires the original HTTPS key and matching coordinator. Keep the private installation archive. |

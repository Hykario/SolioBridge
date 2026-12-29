# BTHome sensors and the optional Matter bridge

## Receive BTHome v2 readings

On a personalized Bridge-MT V1.1 build, sign in over Ethernet or your home Wi-Fi. Open **Integrations → Bluetooth**, enable Bluetooth and choose **Scan for BLE devices**. A sensor must advertise during the five-second scan. A device in the general BLE list may use a different protocol.

1. Under **BTHome sensors**, choose the matching Bluetooth address. For an encrypted sensor, enter its own 32-digit hexadecimal bindkey. **Save sensor** checks a recent advertisement before storing anything. Check the key and scan again if the sensor is rejected.
2. Verify the readings and observation time. With at least one selection, the bridge repeats five-second scans with a short variable pause. Brief events can be missed. The decoder handles common measurements such as battery, temperature, humidity, pressure, illuminance, voltage and motion. See the [object table](bthome.cjs) for supported fields. Parsing stops at an unknown object.
3. Check the configured MQTT broker. A saved sensor with address `00:00:5E:00:53:55` publishes non-retained JSON on `soliobridge/bthome/00005E005355`. Each message contains the latest accepted sample from a scan. The `at` field uses the bridge clock in milliseconds since the Unix epoch. MQTT and the dashboard use the same units.

```json
{"at":1700000000000,"readings":{"temperature":{"value":25.06,"unit":"°C"},"humidity":{"value":50.55,"unit":"%"}}}
```

The local broker listens on loopback. Selecting an external gateway broker sends the Bluetooth address and readings there. Use a trusted broker and MQTT over TLS. Turning Bluetooth off clears current results and stops publication. **Remove** forgets a sensor. Up to 16 sensors may be saved.

Selections and keys live in root-only `/bridgemax/wireless.json` on p8. The dashboard backup and diagnostics omit them. **Protect whole-disk and p8 backups** because they include these keys. A physical factory reset clears them. Encrypted selections require [authenticated BTHome v2 service data](https://bthome.io/encryption/) and increasing counters, persisted before publishing. Plain [BTHome advertisements](https://bthome.io/format/) do not authenticate the sender. Avoid relying on these readings for safety functions.

## Local Matter bridge

This experimental feature requires a persistent build with the optional module, the local MQTT broker, IP connectivity and a controller that accepts Matter developer devices. It uses [matter.js](https://github.com/matter-js/matter.js) directly to keep the runtime small. There is no separate plugin server. Zigbee2MQTT keeps exclusive control of the MG24.

1. Pair Zigbee devices in Zigbee2MQTT or save BTHome sensors above. Under **Integrations → Matter**, choose up to 16 endpoints. Each selection restarts the Matter worker. A temperature and humidity pair uses two endpoints.
2. Zigbee2MQTT must use the same broker and base topic as the dashboard. The bridge reads its [device inventory](https://www.zigbee2mqtt.io/guide/usage/mqtt_topics_and_messages.html) and follows devices by IEEE address. It maps simple switches with a writable `state` supporting `ON` and `OFF`, plus temperature in °C and relative humidity in %. Friendly names containing MQTT separators or wildcards and multi-channel properties such as `state_l1` are unsupported. BTHome temperature and humidity appear after a valid reading.
3. Select **Pair controller** and enter the private code in the controller during the five-minute window. Commissioning uses the local IP network with mDNS and UDP port 5540. It does not use Bluetooth pairing. Keep the controller and bridge on a LAN with IPv6 and multicast enabled. Verify switch control and reports, reboot and repeat without pairing again.

Removing the last endpoint stops the worker. The private Matter selection and fabric state remain under `/bridgemax/app/matter.json` and `/bridgemax/app/matter/` on p8. They are outside the dashboard export. The hardware reset clears them. The worker stops during setup Wi-Fi or loss of both uplinks.

## Build and verification

From the repository root, use Python 3.13, Node.js 24 and npm. The first command installs locked dependencies in a temporary directory, builds a single JS module, runs isolated commissioning tests and copies the module into ignored build output. It requires the npm registry or a populated cache.

```sh
python -B linux/matter/build.py
node --test tests/bridge-bluetooth.test.cjs tests/test_sensors.cjs
python -B tests/test_network_dashboard.py
```

The MQTT.js loopback case requires the [lab app cache](README.md#zigbee2mqtt-gateway). The dashboard check requires Python Playwright and Chromium. To include Matter, set `SOLIO_MATTER_BUNDLE` to the absolute path of the tested module before building the [installer](../firmware/README.md#run-or-package-the-installer) or [personalized image](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build). Use the path syntax of the build environment.

```powershell
$env:SOLIO_MATTER_BUNDLE = (Resolve-Path dev/work/linux/matter/matter.mjs).Path
```

```sh
export SOLIO_MATTER_BUNDLE="$PWD/dev/work/linux/matter/matter.mjs"
```

The bundle includes the upstream Apache-2.0 and MIT license texts. [Package versions and integrity hashes](matter/package-lock.json) and the [build script](matter/build.mjs) identify its inputs. Keep the optional source and notices with any distributed build.

**Virtual evidence.** With Node.js 24.22.3 on x64 Windows, matter.js 0.18.2 produced a 2,730,566-byte uncompressed JS module. An isolated IP simulation paired a controller, delivered a switch command and a temperature report, reopened both nodes with saved state and delivered another command and updated report. The same test passed with the public firmware’s ARM64 Alpine Node.js 24.24.0 under QEMU user-mode emulation.

An MQTT.js loopback test matched decoded BTHome readings to the wire payload. Synthetic HCI tests covered plaintext, valid encryption, wrong keys and duplicate counters. Under ARM64 QEMU, the bundled BlueZ 5.85 `hcidump -R -r` read a synthetic BTSnoop file and the decoder recognized its BTHome report. No physical sensor, Zigbee switch or Matter controller participated.

**Hardware evidence.** The [50,647,040-byte p6 build](../docs/usb-flash.md#firmware-readiness-check) booted on Bridge-MT V1.1 with Matter inactive. Measure RAM and p8 writes with active endpoints. Discovery on both interfaces, live BTHome capture and concurrent operation with Zigbee2MQTT still require hardware testing.

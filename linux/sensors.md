# BTHome sensors and the local Matter bridge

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

The experimental Matter bridge is included in the installed firmware and [full system updates](recovery.md#dashboard-updates). If an older build shows a missing Matter module, use a full system update. Updating Zigbee2MQTT alone leaves the Matter worker unchanged. RAM trials lack the persistent storage needed to keep a pairing.

Connect the installed bridge to Ethernet or home Wi-Fi. Under **Integrations → MQTT broker**, enable **Run Mosquitto on this gateway** and save. Use a controller that accepts Matter developer devices. The bridge uses [matter.js](https://github.com/matter-js/matter.js) directly. Zigbee2MQTT keeps exclusive control of the MG24.

1. Open **Integrations → Matter**. If the list is empty, follow **Zigbee2MQTT** to pair a supported device or **Bluetooth** to save a BTHome sensor. Select a switch, button or reading and choose **Add to Matter**. This starts the worker. You can share up to 16 endpoints. Temperature and humidity count separately. Changing the selection restarts the worker.
2. When the bridge says **Ready to pair**, select **Pair controller** and enter the private code in the controller before the five-minute countdown ends. **Cancel pairing** closes the window early. Keep both devices on a LAN with IPv6 and multicast enabled. Commissioning uses mDNS and UDP port 5540 over IP.
3. Use your controller to switch a load, assign a button press to an automation or check a sensor reading. Verify that the same action works after reboot without pairing again.

Zigbee2MQTT must use the same broker and base topic as the dashboard. The bridge reads its [device inventory](https://www.zigbee2mqtt.io/guide/usage/mqtt_topics_and_messages.html) and follows devices by IEEE address. Friendly names containing MQTT separators or wildcards and multi-channel properties such as `state_l1` are unsupported.

- **Switches** require a writable `state` supporting `ON` and `OFF`.
- **Smart buttons** require a Zigbee2MQTT `action` that supports `single`. The bridge forwards live `single`, `double` and `hold` actions as Matter Generic Switch events. For the [Loginovo ZG-101ZL](https://www.zigbee2mqtt.io/devices/ZG-101ZL.html), use **event** mode. Check the last action and count in Matter settings. The counter resets on removal or restart. Reconnecting never replays retained presses.
- **Sensors** support temperature in °C and relative humidity in %. BTHome readings appear after a valid advertisement.

Removing the last endpoint stops the worker. The private Matter selection and controller credentials remain under `/bridgemax/app/matter.json` and `/bridgemax/app/matter/` on p8. They are outside the dashboard export. The hardware reset clears them. The worker stops during setup Wi-Fi or loss of both uplinks. If it exits unexpectedly, choose **Retry Matter**. A retry or removal of the last controller leaves pairing closed until you select **Pair controller** again.

## Build and verification

For firmware development, run these commands from the repository root with Python 3.13, Node.js 24 and npm. The first command installs locked dependencies in a temporary directory, checks the notices, builds a single JS module, runs isolated commissioning tests and verifies the [reviewed SHA-256](matter/SHA256SUMS). It needs the npm registry or a populated cache.

```sh
python -B linux/matter/build.py
node --test --test-reporter=./tests/quiet.cjs tests/bridge-bluetooth.test.cjs tests/test_sensors.cjs
python -B tests/test_network_dashboard.py
```

The MQTT.js loopback case requires the [lab app cache](README.md#zigbee2mqtt-gateway). The dashboard check requires Python Playwright and Chromium. Both the [signer](recovery.md#preparing-a-package) and [personalized image builder](../docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) require the verified output at `dev/work/linux/matter/matter.mjs`. Build it before packaging. The bridge never runs npm.

When intentionally changing the worker, review the [inputs](matter/package-lock.json) and [build script](matter/build.mjs), refresh [notices and sources](../licensing/README.md#what-ships) if necessary, then run `python -B linux/matter/build.py --update-pin`. Review the checksum change alongside the worker changes and rerun the normal build.

**Virtual evidence.** Node.js 24.24.0 and matter.js 0.18.2 produced identical 2,738,939-byte JS modules on Windows x64 and Linux x64. An isolated IP simulation paired a controller and delivered a switch command, repeated single presses, a double press, a hold and a temperature report. After restarting both nodes with the endpoint order reversed, the controller received a new double press and temperature update and sent another switch command. Resetting the node left pairing closed.

The [ARM64 update test](../tests/test_update_boot.py) mounted the signed runtime read-only in QEMU and verified the worker checksum. With an isolated Ethernet link and loopback Mosquitto, the unprivileged manager started the packaged worker with a simulated Zigbee button and a BTHome reading. It ignored a retained press, counted four live button actions, opened and cancelled pairing and removed both endpoints.

An MQTT.js loopback test matched decoded BTHome readings to the wire payload. Synthetic HCI tests covered plaintext, valid encryption, wrong keys and duplicate counters. Under ARM64 QEMU, the bundled BlueZ 5.85 `hcidump -R -r` read a synthetic BTSnoop file and the decoder recognized its BTHome report. No physical sensor, Zigbee switch or Matter controller participated.

**Hardware evidence.** On Bridge-MT V1.1 over Ethernet, the signed development system update preserved the HTTPS identity and the Zigbee pairing of a Loginovo ZG-101ZL (TS004F). With p8 mounted, Zigbee2MQTT 2.14.4 running and local Mosquitto online, selecting the button started the Matter worker. The dashboard counted live single presses and displayed a timed pairing code on request. Controller commissioning, discovery over Wi-Fi, live switch and sensor traffic, RAM use and p8 writes with active endpoints still need verification.

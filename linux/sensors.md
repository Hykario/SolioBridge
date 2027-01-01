# BTHome sensors and the local Matter bridge

## Receive BTHome v2 readings

On a personalized Bridge-MT V1.1 build, sign in over Ethernet or your home Wi-Fi. Open **Integrations → Bluetooth**, turn on Bluetooth and select **Scan**. A sensor must advertise during the five-second scan. Devices in the general Bluetooth list may use a different protocol.

1. Under **BTHome sensors**, choose the matching Bluetooth address in **Nearby sensor**. For an encrypted sensor, enter its own 32-digit hexadecimal bindkey. **Save sensor** checks a recent advertisement before storing anything. Check the key and scan again if the sensor is rejected.
2. Verify the readings and observation time. With at least one selection, the bridge repeats five-second scans with a short variable pause. Brief events can be missed. The decoder handles common measurements such as battery, temperature, humidity, pressure, illuminance, voltage and motion. See the [object table](bthome.cjs) for supported fields. Parsing stops at an unknown object.
3. Check the configured MQTT broker. A saved sensor with address `00:00:5E:00:53:55` publishes non-retained JSON on `soliobridge/bthome/00005E005355`. Each message contains the latest accepted sample from a scan. The `at` field uses the bridge clock in milliseconds since the Unix epoch. MQTT and the dashboard use the same units.

```json
{"at":1700000000000,"readings":{"temperature":{"value":25.06,"unit":"°C"},"humidity":{"value":50.55,"unit":"%"}}}
```

The local broker listens on loopback. Selecting an external gateway broker sends the Bluetooth address and readings there. Use a trusted broker and MQTT over TLS. Turning Bluetooth off clears current results and stops publication. **Remove** forgets a sensor. Up to 16 sensors may be saved.

Selections and keys live in root-only `/bridgemax/wireless.json` on p8. The dashboard backup and diagnostics omit them. **Protect whole-disk and p8 backups** because they include these keys. A physical factory reset clears them. Encrypted selections require [authenticated BTHome v2 service data](https://bthome.io/encryption/) and increasing counters, persisted before publishing. Plain [BTHome advertisements](https://bthome.io/format/) do not authenticate the sender. Avoid relying on these readings for safety functions.

## Local Matter bridge

The local Matter bridge is included in the installed firmware and [full system updates](recovery.md#dashboard-updates). Updating Zigbee2MQTT alone leaves the Matter worker unchanged. RAM trials lack the persistent storage needed to keep a pairing.

Connect the installed bridge to Ethernet or home Wi-Fi. Under **Integrations → MQTT broker**, turn on **Local broker** and select **Save & restart**. Use a controller that accepts Matter developer devices. The bridge uses [matter.js](https://github.com/matter-js/matter.js) directly. Zigbee2MQTT keeps exclusive control of the MG24.

1. Open **Integrations → Matter**. If the list is empty, follow **Zigbee2MQTT** to pair a supported device or **Bluetooth** to save a BTHome sensor.
2. Search the quick list by device name, type or source. **Shared** shows what your controller can access. **Available** shows what you can add. Turn on **Share** beside a device or reading. The first selection starts Matter. Each change saves immediately and restarts the Matter worker.
3. When the bridge says **Ready to pair**, select **Pair controller**. Scan the QR code with your controller app or enter the manual code before the five-minute countdown ends. Keep both codes private. Pairing, expiry or **Cancel pairing** clears them from the dashboard. Keep both devices on a LAN with IPv6 and multicast enabled. Commissioning uses mDNS and UDP port 5540 over IP.
4. Use your controller to dim a light, assign a button press to an automation or check a sensor reading. Verify that the same action works after reboot without pairing again. To stop sharing, turn off **Share** in the list.

**Capacity.** SolioBridge has no fixed Matter endpoint count limit. Each selection uses one endpoint, so a sensor sharing temperature and humidity uses two. Available memory and the controller determine practical capacity. If the worker stops after adding devices, remove the latest selections and check that the remaining devices respond. The [Bluetooth receiver](#receive-bthome-v2-readings) has its own limit of 16 saved BTHome sensors.

Zigbee2MQTT must use the same broker and base topic as the dashboard. The bridge reads the full [device inventory](https://www.zigbee2mqtt.io/guide/usage/mqtt_topics_and_messages.html) from MQTT messages up to 2 MiB and follows devices by IEEE address. Friendly names containing MQTT separators or wildcards and multi-channel properties such as `state_l1` are unsupported.

- **Lights** appear once, with the controls Zigbee2MQTT exposes. On/Off Light requires a writable `state` supporting `ON` and `OFF`. Dimmable Light adds `brightness`. Extended Color Light also needs writable XY color. A light with brightness and color temperature alone appears as dimmable.
- **Switches** require a writable `state` supporting `ON` and `OFF`.
- **Smart buttons** require a Zigbee2MQTT `action` that supports `single`. The bridge forwards live `single`, `double` and `hold` actions as Matter Generic Switch events. For the [Loginovo ZG-101ZL](https://www.zigbee2mqtt.io/devices/ZG-101ZL.html), use **event** mode. Check the last action and count in Matter settings. The counter resets on removal or restart. Reconnecting never replays retained presses.
- **Contact Sensor** uses Zigbee2MQTT `contact`. True means closed and false means open.
- **Occupancy Sensor** uses `occupancy`. True means occupied.
- **Light Sensor** uses `illuminance` in lux. The bridge converts lux to Matter's logarithmic scale.
- **BTHome** and Zigbee2MQTT both support temperature in °C, relative humidity in %, occupancy and illuminance. BTHome readings appear after a valid advertisement.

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

**Virtual evidence.** With Node.js 24.24.0 and matter.js 0.18.2 on Windows x64, the [isolated IP test](../tests/test_matter.mjs) commissioned a controller with the decoded QR payload, reset the node, then paired by manual code with 64 endpoints. It exercised power, dimming, XY color, hue and saturation, color temperature, contact, occupancy, lux, switch commands, button events and temperature reports. Reversing the endpoint order on restart preserved every endpoint number and the controller pairing.

The [manager tests](../tests/test_sensors.cjs) found 300 synthetic Zigbee switches and saved and restored a selection of 64. A separate Chromium test used 999 shared switches and one available contact sensor. At 1,280 px in English and 320 px in German, searching for the end of the sensor's long name found it. Turning sharing on and off changed the saved selection from 999 to 1,000 and back. This exercised the dashboard and manager with simulated MQTT and a stub worker. It does not establish how many active endpoints the bridge or controller can handle.

The [ARM64 update test](../tests/test_update_boot.py) mounted the test-signed runtime read-only in QEMU and verified the worker checksum. With an isolated Ethernet link and loopback Mosquitto, the unprivileged manager started 32 endpoints covering all six new types, a simulated Zigbee button and a BTHome reading. It ignored a retained press, counted four live button actions, opened pairing, cleared both codes on cancellation and removed all endpoints.

An MQTT.js loopback test matched decoded BTHome readings to the wire payload. Synthetic HCI tests covered plaintext, valid encryption, wrong keys and duplicate counters. Under ARM64 QEMU, the bundled BlueZ 5.85 `hcidump -R -r` read a synthetic BTSnoop file and the decoder recognized its BTHome report. No physical sensor, Zigbee switch or Matter controller participated.

**Hardware evidence.** On Bridge-MT V1.1 over Ethernet, the signed development system update preserved the HTTPS identity and the Zigbee pairing of a Loginovo ZG-101ZL (TS004F). With p8 mounted, Zigbee2MQTT 2.14.4 running and local Mosquitto online, selecting the button started the Matter worker. The dashboard counted live single presses and displayed a timed pairing code on request. Controller commissioning, discovery over Wi-Fi, live switch and sensor traffic, RAM use and p8 writes with active endpoints still need verification.

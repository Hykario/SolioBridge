# SolioBridge API and MQTT

Use HTTPS for direct requests from a local app or MQTT for continuous status updates and Home Assistant. Both integrations manage the bridge itself. Zigbee device readings, pairing and device commands stay in Zigbee2MQTT.

## MQTT and Home Assistant

1. Open **Integrations → MQTT broker**. For Home Assistant, save the same external broker used by its [MQTT integration](https://www.home-assistant.io/integrations/mqtt/). The built-in broker listens only on the bridge.
2. Enable **SolioBridge on MQTT**. Enter a **Bridge name** and choose **Save**. This publishes the name in MQTT state and updates the Home Assistant device name when discovery is enabled. You can also save the name before turning on publishing.
3. Enable **Home Assistant discovery** to add a single SolioBridge device with gateway status, firmware version, CPU usage, chip temperature, uptime, available memory and free storage. This uses the default `homeassistant` discovery prefix. The discovery switch on the Zigbee2MQTT page is independent.
4. Optionally enable **Allow panel control** for two switches and a volume slider. **Limit command publishing to trusted clients using your broker’s access rules.** MQTT clients use broker permissions. They do not need an HTTPS token.

All three switches start off. The **Zigbee2MQTT** and **SolioBridge on MQTT** indicators show separate connections to the saved broker. The first follows Zigbee2MQTT console connection events and the second follows the bridge MQTT client. **Test connection** checks the form values without switching the running clients.

A name change keeps existing subscriptions, device identity and entity IDs. To move the MQTT messages as well, edit **Base topic** and choose **Save**. Use a unique value of 1 to 64 letters (A-Z or a-z), digits, underscores or hyphens. The Zigbee2MQTT topic and `homeassistant` are reserved. With publishing enabled, the bridge needs a connection to clear the old retained state and availability. Update direct MQTT subscriptions, commands and broker permissions accordingly. Use the displayed topic for `<base>`.

| Topic | Payload |
| --- | --- |
| `<base>/availability` | Retained `online` or `offline`, with an offline last will |
| `<base>/state` | Retained JSON with `name`, `health`, `system`, `updates` and `panel`, refreshed about every 30 seconds and on panel changes |
| `<base>/set/light` | `ON` or `OFF` for the status light |
| `<base>/set/feedback` | `ON` or `OFF` for the spoken IP address on a short button press |
| `<base>/set/volume` | Integer from 0 to 100. Zero mutes the speaker. |

Publish commands without retention. The bridge ignores retained messages replayed on subscription. Check the reported state for confirmation. Restart is available only through the dashboard and authorized HTTPS requests.

Allow the bridge to publish state and availability and subscribe to the three command topics if enabled. Discovery also needs publish access to `homeassistant/device/<id>/config` and subscribe access to `homeassistant/status`. The device ID is the original generated base topic. It stays fixed even after a topic change. SolioBridge announces itself on connection, on rename and when Home Assistant sends `online`.

Turn off bridge MQTT before switching brokers. Disabling discovery removes the retained discovery record. Disabling publishing also clears state and availability and turns off both options. If the broker was offline, clear stale retained records there with empty retained payloads. Bridge integration preferences are separate from dashboard backups.

## HTTPS access

Connect from the same subnet over Ethernet or Wi-Fi. The setup network and RAM trial do not provide API access.

1. Open **Bridge → Security → API tokens**. Copy the API address.
2. Choose **Create token** and name the app. Keep monitoring tokens read-only. **Allow bridge control** also grants permission to restart the bridge.
3. Save the token before closing the dialog. Send it as `Authorization: Bearer <token>`. Keep it out of URLs, logs and source code.

Use one token per app, up to eight. **Revoke** removes access immediately. Tokens stay valid until revoked or a factory reset. Changing the password or signing out leaves tokens active. Only hashes are stored on the bridge and dashboard backups exclude them. Recreate any development tokens issued before the bridge-only permission was introduced.

## HTTPS endpoints

All paths start at `/api/v1`. Send a `GET` request to that address to discover the routes available to your token.

| Method and path | Result |
| --- | --- |
| `GET /health` | Gateway phase, uptime in seconds, restart count, local broker status, Zigbee2MQTT connection (`zigbeeMqtt`) and update flags |
| `GET /system` | Installed versions, CPU usage, temperature in °C, RAM and storage in MiB, network and clock status |
| `GET /updates` | System and Zigbee2MQTT schedules, time zone and update flags |
| `GET /panel` | Status light, speaker volume, spoken IP setting and button press count. Unavailable values are `null`. |
| `POST /panel` | Change one setting with `{"light":true}`, `{"feedback":false}` or `{"volume":35}`. Returns the updated panel state. |
| `POST /restart` | Requires `{"confirm":true}`. HTTP 202 indicates a scheduled restart. Both web apps disconnect. |

## Try HTTPS from Bash

Use the public certificate from the installer backup and a host name covered by that certificate. Check its SHA-256 fingerprint against `release/access/fingerprint.txt` before connecting.

```bash
base=https://soliobridge.local/api/v1
cert=/path/to/release/access/cert.pem
read -rsp 'API token: ' token
echo
bridge_api() {
  printf 'Authorization: Bearer %s\n' "$token" |
    curl --silent --show-error --fail-with-body --cacert "$cert" --header @- "$@"
}
bridge_api "$base/health"
bridge_api "$base/panel"
# Optional, with a bridge control token
bridge_api --header 'Content-Type: application/json' --data '{"volume":35}' "$base/panel"
unset token
```

- **400 / 413** — Check the JSON content type, field and value. The request limit is 1 KiB.
- **401 / 403** — Check the token and its permissions. Browser clients must use the bridge’s own origin. Dashboard cookies alone cannot authorize API requests.
- **404 / 405** — Check the exact route and method. Omit query parameters.
- **409 / 503** — Wait for startup, panel activity or a pending operation to finish. Check health before retrying.

## Verification

A Bridge-MT V1.1 running signed v1.2.2-beta.6 over Ethernet returned the four status resources and rejected Zigbee device routes for both permission levels. The panel settings changed and were restored through HTTPS. A control token survived an API restart and stopped working after revocation. Zigbee2MQTT 2.15.0, herdsman 11.4.3, the MG24 coordinator on 8.0.2 build 397 and 59 pairings were unchanged.

On the same bridge, signed v1.2.2-beta.7 preserved the gateway settings, MQTT topic, publishing preferences, coordinator and 59 pairings. Both clients reported connected to the external broker after startup. Three fresh Zigbee device publications were observed without MQTT errors. Discovery and panel control stayed off.

The [ARM64 broker test](../tests/bridge-mqtt-worker.cjs) verified discovery, renaming with stable device identity, topic changes, Home Assistant birth handling, retained command rejection, volume and cleanup with an isolated Mosquitto instance. Testing with a live Home Assistant instance remains on the [roadmap](roadmap.md#network-and-dashboard).

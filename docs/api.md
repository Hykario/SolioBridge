# Local bridge API

Use the API to monitor the bridge, collect recent Zigbee readings and control supported lights and switches. It runs on the dashboard’s HTTPS port on Ethernet and Wi-Fi. Connect from the same subnet. The setup network and RAM trial do not provide API access.

## Connect an app

1. Open **Bridge → Security → API tokens**. Copy the API address.
2. Select **Create token** and name the app. Leave **Allow device control** off for monitoring. Enabling it lets the app operate **all supported lights and switches** on this bridge.
3. Save the token in the app’s secret store before closing the dialog. Send it as `Authorization: Bearer <token>` on every request. Keep it out of URLs, logs and source code.

Use one token per integration, up to eight. **Revoke** removes access immediately. To rotate a token, create a replacement under a new name, update your app and revoke the old one. Tokens have no automatic expiry. Dashboard sign-out and password changes leave them active. The bridge stores token hashes on persistent storage, excludes them from dashboard backups and removes them on factory reset.

## Try it from Bash

Use the public certificate from the original installer backup. Check its SHA-256 fingerprint against `release/access/fingerprint.txt` and use a host name covered by that certificate. Keep the private key in the backup.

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
bridge_api "$base/devices"
```

Copy a device’s `id` from the response. Use the lowercase IEEE address, which stays the same when you rename the device. Check the device’s `controls` list before sending a command.

```bash
id=0x00124b0000000001
bridge_api "$base/devices/$id"
# A control token and a dimmable light are required for this example.
bridge_api --header 'Content-Type: application/json' \
  --data '{"on":true,"brightness":128}' "$base/devices/$id/set"
unset token
```

## Endpoints

All paths below start at `/api/v1`. Request that address with `GET` to discover the routes available to your token.

| Method and path | Result |
| --- | --- |
| `GET /health` | Gateway phase, uptime in seconds, restart count, local broker status and update flags. Check `phase` for `Running` even if HTTP returns 200. |
| `GET /system` | Installed SolioBridge, Zigbee2MQTT and herdsman versions, CPU usage, chip temperature in °C, RAM and storage in MiB, network and clock status |
| `GET /updates` | System and Zigbee2MQTT schedules with local time, time zone, running state and update trial or failure flags |
| `GET /zigbee` | Coordinator address, type, firmware revision and build, channel, joining status and paired device count |
| `GET /devices` | Array of paired Zigbee devices, excluding the coordinator |
| `GET /devices/{id}` | One device with its name, model, vendor, support status, controls and last known state |
| `POST /devices/{id}/set` | Submit a JSON command with a control token. Accepts `on` as a boolean and `brightness` as an integer from 0 to 254 where supported. |

State contains available readings such as `temperature`, `humidity`, `battery`, `contact`, `occupancy`, `power`, `linkquality` and `last_seen`. Missing values mean no reading is available. These are cached Zigbee2MQTT values and can be stale. For monitoring many devices, request the full list once per polling interval. Use MQTT for continuous events.

A **202** means the bridge sent the command to Zigbee2MQTT. Read the device again to check the reported result. A brightness-only command leaves the on/off choice unspecified. The API does not expose arbitrary MQTT commands, pairing, credentials, backups or firmware installation.

## Troubleshooting

- **400 / 413** — Check the JSON content type, field names, value types and device controls. The request limit is 1 KiB.
- **401 / 403** — Check the token and its permissions. Browser clients must use the bridge’s own origin. Dashboard cookies alone cannot authorize API requests.
- **404 / 405** — Check the exact route, device ID and method. Omit query parameters.
- **429 / 503** — Back off and retry. The bridge handles up to two concurrent Zigbee snapshots. Device access pauses while the gateway starts, validates an update or performs another operation.

## Verification

On a Bridge-MT V1.1 running v1.2.2-beta.5 with Zigbee2MQTT 2.15.0 and herdsman 11.4.3, the LAN API returned all 59 paired devices with readings in one 0.46-second request. Of these, 27 advertised controls. The coordinator stayed on MG24 8.0.2 build 397. MQTT publishing resumed after the signed update.

The bridge rejected writes with a read-only token, invalid values with a control token and reads with both revoked tokens. The [offline tests](../tests/test_api.cjs) verified the command sent to a simulated frontend. Physical switching and dimming remain [open tests](roadmap.md#network-and-dashboard).

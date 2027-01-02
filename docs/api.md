# SolioBridge API and MQTT

Use HTTPS for direct requests from a local app or MQTT for continuous status updates and Home Assistant. Both integrations manage the bridge itself. Zigbee device readings, pairing and device commands stay in Zigbee2MQTT.

## MQTT and Home Assistant

1. Open **Integrations → MQTT broker**. For Home Assistant, save the same external broker used by its [MQTT integration](https://www.home-assistant.io/integrations/mqtt/). The built-in broker listens only on the bridge.
2. Under **SolioBridge on MQTT**, choose **Rename** to set a **Friendly name**. Enable publishing when ready. The friendly name is the MQTT base topic, the `name` in bridge state and the device name sent to Home Assistant.
3. Enable **Home Assistant discovery** to add a single SolioBridge device with gateway status, firmware version, CPU usage, chip temperature, uptime, available memory and free storage. This uses the default `homeassistant` discovery prefix. The discovery switch on the Zigbee2MQTT page is independent.
4. Optionally enable **Allow panel control** for two switches and a volume slider. **Limit command publishing to trusted clients using your broker’s access rules.** MQTT clients use broker permissions. They do not need an HTTPS token.
5. Enable **Allow restarts and updates** to add **Restart bridge** and **Restart Zigbee2MQTT** buttons and enable **Install** on the firmware update entity. This permission works independently of panel control. Restrict publish access before enabling it.

All four switches start off. The **Zigbee2MQTT** and **SolioBridge on MQTT** indicators show separate connections to the saved broker. The first follows Zigbee2MQTT console connection events and the second follows the bridge MQTT client. **Test connection** checks the form values without switching the running clients.

### Firmware updates in Home Assistant

With MQTT discovery connected, SolioBridge checks for compatible signed stable releases at startup and every six hours. [Home Assistant shows available updates in Settings](https://developers.home-assistant.io/docs/core/entity/update/). Open the SolioBridge update to see the installed and latest versions and the release link. **Install** requires **Allow restarts and updates**. To approve each update yourself, turn off the automatic bridge firmware schedule in the dashboard. The independent Zigbee2MQTT schedule is unchanged.

For an additional Home Assistant notification, paste [this automation](soliobridge-update.yaml) into a new automation in YAML mode. Replace the sample entity ID with the firmware update entity on your SolioBridge device. The alert links to Updates and clears when the entity switches off.

Installation checks the release again, chooses the latest compatible signed system package, verifies it and backs up the coordinator before reboot. It includes the bundled Zigbee2MQTT and herdsman versions. MG24 firmware stays separate. Requests cannot supply a URL or package. If no eligible release exists, the bridge stays running. The update entity is read-only while MQTT maintenance commands are disabled.

### Rename the bridge

Choose a unique name up to 64 characters long. Letters, digits, spaces, underscores, periods and hyphens are allowed. The Zigbee2MQTT base topic and `homeassistant` are reserved. The name is case sensitive. Use the displayed friendly name for `<base>` below.

Renaming moves MQTT state, availability and command topics. Update any direct subscriptions, publishers and broker access rules. If publishing is enabled, connect to the broker first so the bridge can clear the old retained messages.

With discovery enabled, **Update Home Assistant entity IDs** starts off for each rename. Leave it off to preserve existing IDs. Turn it on to remove and rediscover the bridge entities with IDs based on the new name, such as `sensor.front_hall_cpu` for `Front hall`. Keep Home Assistant connected during the rename. Check dashboards and automations that reference old IDs. [Home Assistant assigns the final IDs](https://www.home-assistant.io/integrations/sensor.mqtt/#default_entity_id) and may add a suffix for conflicts. The hardware identifier and unique IDs stay fixed.

### MQTT topics

| Topic | Payload |
| --- | --- |
| `<base>/availability` | Retained `online` or `offline`, with an offline last will |
| `<base>/state` | Retained JSON with `name`, `firmware`, `health`, `system`, `updates` and `panel`, refreshed about every 30 seconds and on panel changes |
| `<base>/set/light` | `ON` or `OFF` for the status light |
| `<base>/set/feedback` | `ON` or `OFF` for the spoken IP address on a short button press |
| `<base>/set/volume` | Integer from 0 to 100. Zero mutes the speaker. |
| `<base>/set/restart` | `PRESS` to restart the bridge |
| `<base>/set/restart_z2m` | `PRESS` to restart Zigbee2MQTT only |
| `<base>/set/install_firmware` | `INSTALL` to check and install signed bridge firmware |
| `<base>/result` | Non-retained command name and `accepted` or `busy` when the connection remains open |

Publish commands without retention. The bridge ignores retained messages replayed on subscription. A bridge restart disconnects MQTT before a reply. Check availability and state after reconnecting. The `firmware` object in `<base>/state` supplies the [MQTT update entity](https://www.home-assistant.io/integrations/update.mqtt/) with version and progress information.

Allow the bridge to publish state, availability and command results and subscribe to the enabled command topics. Discovery also needs publish access to `homeassistant/device/<id>/config` and subscribe access to `homeassistant/status`. The device ID is the generated hardware identifier. It stays fixed across renames. SolioBridge announces itself on connection, on rename and when Home Assistant sends `online`.

Turn off bridge MQTT before switching brokers. Disabling discovery removes the retained discovery record. Disabling publishing also clears state and availability and turns off discovery and both control permissions. If the broker was offline, clear stale retained records there with empty retained payloads. Bridge integration preferences are separate from dashboard backups.

## HTTPS access

Connect from the same subnet over Ethernet or Wi-Fi. The setup network and RAM trial do not provide API access.

1. Open **Bridge → Security → API tokens**. Copy the API address.
2. Choose **Create token** and name the app. Keep monitoring tokens read-only. **Allow bridge control** also grants permission to restart the bridge or Zigbee2MQTT and install signed firmware.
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
| `POST /z2m/restart` | Requires `{"confirm":true}`. HTTP 202 indicates a Zigbee2MQTT restart. The dashboard stays online. |
| `POST /firmware/install` | Requires `{"confirm":true}`. HTTP 202 starts a release check. Poll `GET /updates` for progress. |

The one-time install request leaves both automatic schedules intact. Follow `system.request` in the update response or `updates.system.request` in MQTT state. Values include `checking`, `downloading`, `installing`, `current`, `skipped` and `failed`. After reboot, verify the installed version and health flags. The request status resets on boot.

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

On signed v1.2.2-beta.8, the external broker retained the same device identifier and ten components. The device name and state name matched the existing MQTT topic. Both clients reconnected and fresh Zigbee traffic resumed with all 59 pairings intact. Zigbee2MQTT needed one automatic startup retry. Its cause could not be established from the remaining logs.

On Bridge-MT V1.1, signed v1.2.2-beta.9 passed the Ethernet update trial after one automatic Zigbee2MQTT startup retry. The external broker retained 13 components with both control permissions enabled. The update entity advertised the install command and reported matching installed and latest versions. No newer compatible release was available. A non-retained MQTT restart of Zigbee2MQTT kept the bridge publisher connected. Fresh device reports resumed with all 59 pairings and the same coordinator. The HTTPS check verified route permissions, required confirmation and token revocation.

The [ARM64 broker test](../tests/bridge-mqtt-worker.cjs) verified discovery, renaming with stable device identity, optional removal and rediscovery with new default entity IDs, Home Assistant birth handling, retained command rejection, volume, both restarts and the update install payload against a simulated manager, and cleanup with an isolated Mosquitto instance. Testing with a live Home Assistant instance remains on the [roadmap](roadmap.md#network-and-dashboard).

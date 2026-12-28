# Standalone Zigbee2MQTT for ARM64 Linux

This application bundle includes Node.js, its musl loader, libraries and Zigbee2MQTT. It needs a non-root Linux account, executable storage, a POSIX shell and an external MQTT broker. On other CPU architectures the launcher uses `qemu-aarch64`. **Never submit the archive to a firmware updater or write it to raw storage.**

## Test the extracted application

From the extracted directory, check the native serial binding without opening a device. Then start the setup form with a new, empty data directory.

```sh
./bridge-z2m --check
data=$(mktemp -d)
ZIGBEE2MQTT_DATA="$data" ./bridge-z2m --run
```

Open [local onboarding](http://127.0.0.1:18089/) on that host. Stop with Ctrl+C. For normal use, set `ZIGBEE2MQTT_DATA` to an absolute, private, persistent directory and configure the broker, frontend and authentication. Never reuse the manufacturer's data directory or open a radio controlled by another service.

## Rebuild from the repository

The packaging script verifies `dev/work/linux/out/pcupid/SHA256SUMS`, including the RAM filesystem. After the PCUPID RAM build, use a non-root Linux account with Bash, GNU tar, gzip, cpio, sha256sum and Python 3. Run from the repository root.

```sh
bash linux/pack-app.sh
bash tests/test_app.sh
```

The test checks `dev/work/linux/out/bridge-z2m-arm64.tar.gz`, the native binding and the local setup page. It does not test the physical coordinator or installation through the SONOFF web console.

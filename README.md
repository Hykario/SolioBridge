<p align="center">
  <img src="docs/assets/soliobridge.png" width="160" height="160" alt="SolioBridge logo">
</p>

<h1 align="center">SolioBridge</h1>
<p align="center"><strong>Run Zigbee2MQTT and Mosquitto directly on a SONOFF Bridge Max Turbo.</strong></p>
<p align="center">
  <a href="firmware/README.md#desktop-installer">Installation</a> ·
  <a href="docs/README.md">Hardware and wiring</a> ·
  <a href="linux/README.md#browser-access-over-ethernet">Dashboard</a> ·
  <a href="firmware/README.md#restore-sonoff">Recovery</a> ·
  <a href="docs/roadmap.md">Roadmap</a>
</p>

SolioBridge gives the bridge a local web dashboard and runs the Zigbee coordinator, MQTT broker and network controls on the device. Manage it over Ethernet or Wi-Fi, scan for Bluetooth LE devices, and open Zigbee2MQTT with the same login. No separate computer is needed for everyday use.

SolioBridge’s original code is licensed under the [GNU General Public License, version 3 only](LICENSE) (`GPL-3.0-only`). See [third-party notices and source code](licensing/README.md) for bundled components and their separate terms.

> [!IMPORTANT]
> **Experimental firmware for Bridge-MT V1.1 with stock V1.1.0, SDK 197 only.** Installation requires opening the enclosure, a 3.3 V USB-to-UART adapter and wired Ethernet. Read the [hardware test record](docs/usb-flash.md#firmware-readiness-check) before connecting anything.

## Before you install

The [Windows x64 installer](firmware/README.md#desktop-installer) builds the firmware on your PC. Installation and stock recovery both work over your local network without Internet access, WSL or Python.

1. **Check the hardware.** Match the [board and UART pads](docs/README.md#shield-side) and [disk layout](docs/usb-flash.md#live-storage-inspection). Leave the adapter supply and FLASH jumper disconnected.
2. **Choose the right procedure.** Use the desktop installer on a stock bridge. For an existing installation, [upgrade manually with its current archive](docs/usb-flash.md#updating-p6-with-a-personalized-ethernet-build) to preserve the device identity. To explore without writing flash, use the [RAM trial](linux/README.md#build-and-try-the-root-in-ram).
3. **Keep the recovery files.** The installer reads the disk twice and checks the captures. Keep the complete archive on separate private storage. A settings export alone cannot restore the factory system or the coordinator.

SolioBridge installs an ARM64 Alpine filesystem on partition 6 and stores application data in a dedicated directory on partition 8. The original bootloader, signed Linux kernel, partition 7 recovery environment and radio firmware remain in place. The [bundled image](firmware/README.md) is the verified starting point for the installer. **Never send it to the SONOFF updater or write it over the whole disk.**

## First sign-in

Find the `bridge-mt-test` lease on your router. Open `https://<bridge-ip>/` and compare the certificate fingerprint with the one in your private archive. Select **Start setup**, tap the hardware button within 60 seconds and [create your password](linux/README.md#first-password) within five minutes. There is no default password.

| Service | Address | What you can do |
| --- | --- | --- |
| SolioBridge | `https://<bridge-ip>/` | Configure [Wi-Fi and Bluetooth](linux/README.md#wi-fi-and-bluetooth), [IPv4](linux/README.md#ipv4-settings), light and sound |
| Zigbee2MQTT | `https://<bridge-ip>:8080/` | Pair devices and manage the Zigbee network |
| Ethernet health | `http://<bridge-ip>:8082/health` | Read startup and storage status without entering credentials |

If both network connections are down and Wi-Fi is enabled, join `SolioBridge-Setup-XXXX` and open `https://192.168.4.1/`. Check the certificate before signing in. Keep a separate Zigbee2MQTT backup before a [factory reset](linux/README.md#physical-factory-reset).

## Development

| Directory | Contents |
| --- | --- |
| [firmware/](firmware/) | Verified base, checksum, per-device preparation and installer guide |
| [installer/](installer/) | Native Rust desktop installer, hardware checks and recovery |
| [linux/](linux/) | Gateway, dashboard, maintenance tools and ARM64 build scripts |
| [tests/](tests/) | Offline tests, virtual boot checks and explicit hardware checks |
| [docs/](docs/README.md) | Hardware diagrams, storage layout, test results and roadmap |
| [ci/](ci/) | Windows packaging dependencies and build tools |
| `dev/` | Ignored local workspace for `local-backups/`, build outputs and experiments |

From the repository root with Rust, Python 3.13, OpenSSL, a POSIX shell and Node.js 24, run the [offline checks](tests/README.md) without a bridge.

```sh
python -B linux/bridge_trial.py --verify-public firmware/root.squashfs
cargo test --locked --release --manifest-path installer/Cargo.toml
python -B -m unittest discover -s tests
node --test tests/bridge-bluetooth.test.cjs tests/test_ipv4.cjs tests/test_panel.cjs tests/test_radio.cjs
```

See the [QEMU development guide](linux/README.md#zigbee2mqtt-gateway) and [component sources](docs/components.md). Keep private images, keys, device identifiers, network details and raw logs out of commits, issues and pull requests.

SolioBridge is an independent community project. SONOFF and Zigbee2MQTT are referenced to describe hardware and software compatibility.

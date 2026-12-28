# Testing SolioBridge

Run the following from the repository root. The offline suite uses synthetic disks, temporary files, mocked serial traffic and local fixtures. It does not install firmware.

```sh
python -B linux/bridge_trial.py --verify-public firmware/root.squashfs
python -B -m unittest discover -s tests
node --test tests/bridge-bluetooth.test.cjs tests/test_ipv4.cjs tests/test_panel.cjs tests/test_radio.cjs
```

Use Python 3.13 with OpenSSL PSK support and Node.js 24. Install Tk to exercise the desktop installer with a display. Shell tests use a POSIX shell and GNU utilities. On Windows run the Linux-only reset tests as an unprivileged user in WSL using `python3 -B tests/test_factory_reset.py`. Check the skip count on each platform.

For one suite, use `python -B -m unittest discover -s tests -p "test_installer*.py"`. The [virtual lab](../linux/README.md#zigbee2mqtt-gateway) has separate instructions for browser, MQTT, Zigbee and QEMU integration checks. Some of these require a prepared app dependency cache in `dev/work/linux/`.

Run [physical checks](../docs/usb-flash.md#test-install-and-verify) only on the intended bridge with its own backup. Do not run every script in this directory as a batch.

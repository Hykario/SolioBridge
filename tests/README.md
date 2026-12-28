# Testing SolioBridge

Run the following from the repository root. The offline suite uses synthetic disks, temporary files, mocked serial traffic and local fixtures. It does not install firmware.

```sh
python -B linux/bridge_trial.py --verify-public firmware/root.squashfs
cargo test --locked --release --manifest-path installer/Cargo.toml
python -B -m unittest discover -s tests
node --test tests/bridge-bluetooth.test.cjs tests/test_ipv4.cjs tests/test_panel.cjs tests/test_radio.cjs
```

Use stable Rust with OpenSSL development libraries, Python 3.13 with OpenSSL PSK support and Node.js 24. The Rust tests use synthetic serial traffic, loopback TLS, simulated approval and full-size synthetic disk images. On Windows see [build requirements](../firmware/README.md#run-or-package-the-installer). Shell tests use a POSIX shell and GNU utilities. On Windows run the Linux-only reset tests as an unprivileged user in WSL using `python3 -B tests/test_factory_reset.py`. Check the skip count on each platform.

For an optional local rebuild, set `SOLIO_TEST_RUN` to a trusted installer folder containing `stock/` and run `cargo test --locked --release --manifest-path installer/Cargo.toml offline_personalized_build -- --ignored`. This uses a working Linux builder, temporary copies and a test address. Keep the input private. The [virtual lab](../linux/README.md#zigbee2mqtt-gateway) has separate instructions for browser, MQTT, Zigbee and QEMU integration checks. Some of these require a prepared app dependency cache in `dev/work/linux/`.

Run [physical checks](../docs/usb-flash.md#test-install-and-verify) only on the intended bridge with its own backup. Do not run every script in this directory as a batch.

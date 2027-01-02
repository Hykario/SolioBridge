#!/usr/bin/env bash
# Run from the checkout root with Node.js 24.
set -euo pipefail

(cd ci/quality && npm ci --ignore-scripts --no-audit --no-fund)
git ls-files -z --cached --others --exclude-standard -- '*.js' '*.cjs' '*.mjs' |
    xargs -0 -r -n1 node --check
git ls-files -z --cached --others --exclude-standard -- '*.js' '*.cjs' '*.mjs' '*.html' '*.css' |
    xargs -0 ci/quality/node_modules/.bin/eslint --config ci/quality/eslint.config.mjs --max-warnings=0 --

# Clean CI checkouts need the pinned MQTT, WebSocket and Zigbee libraries.
# Leave an existing developer lab and its native bindings untouched.
app=dev/work/linux/app
if [[ ! -d $app ]]; then
    mkdir -p "$app"
    cp linux/package.json linux/package-lock.json "$app/"
    (cd "$app" && npm ci --ignore-scripts --no-audit --no-fund)
fi

# Keep an explicit offline suite. Other test_*.cjs scripts expect a running VM or browser.
node --test --test-reporter=./tests/quiet.cjs \
    tests/bridge-bluetooth.test.cjs tests/test_sensors.cjs tests/test_api.cjs tests/test_bridge_mqtt.cjs tests/test_panel.cjs tests/test_quiet.cjs \
    tests/test_ipv4.cjs tests/test_network.cjs tests/test_radio.cjs tests/test_cpu_power.cjs tests/test_cpu_metrics.cjs tests/test_ssh.cjs \
    tests/test_gateway.cjs tests/test_system.cjs tests/test_native_settings.cjs tests/test_zigbee.cjs \
    tests/test_updates.cjs tests/test_update_slots.cjs tests/test_update_schedule.cjs \
    tests/test_installed_loader.cjs ci/test_sign_update.cjs
node tests/test_ethernet_proxy.cjs

#!/usr/bin/env bash
# Use the same unprivileged Linux checks on both providers.
set -euo pipefail
export PATH="$PATH:/usr/sbin:/sbin"

ruff check --no-cache --config ci/quality/ruff.toml ci firmware installer licensing linux tests
python -B linux/bridge_trial.py --verify-public firmware/root.squashfs
python -B -m unittest discover -s ci -p 'test_*.py'
python -B tests/run_offline.py --fail-on-skip
python -B tests/test_network_dashboard.py

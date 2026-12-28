"""Read-only gateway sampling. No application logs or credentials are recorded."""

import argparse
import csv
import json
import sys
import time
from urllib.request import urlopen


def sample(seconds, interval, fixture):
    port = 28081 if fixture else 18081
    url = f"http://127.0.0.1:{port}/status"
    columns = "uptime available low manager z2m peak free cpu restarts".split()
    start = time.monotonic()
    previous = None
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["elapsed", "build", "phase", "broker", *columns])
    while True:
        with urlopen(url, timeout=10) as r:
            s = json.load(r)
        elapsed = round(time.monotonic() - start, 1)
        if bool(s["fixture"]) != fixture or (
            previous
            and (previous["uptime"] > s["uptime"] or previous["build"] != s["build"])
        ):
            raise RuntimeError("Guest changed during test")
        writer.writerow(
            [elapsed, s["build"], s["phase"], s["broker"], *[s[k] for k in columns]]
        )
        previous = {"build": s["build"], "uptime": s["uptime"]}
        if elapsed >= seconds:
            break
        time.sleep(min(interval, seconds - elapsed))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--seconds", type=int, default=300)
    cli.add_argument("--interval", type=int, default=5)
    cli.add_argument("--fixture", action="store_true")
    args = cli.parse_args()
    if min(args.seconds, args.interval) < 1:
        cli.error("Use positive durations")
    sample(args.seconds, args.interval, args.fixture)

"""Integration checks against the isolated --fixture gateway, never the main data disk."""

import json
import socket
import sys
import time
from urllib.request import urlopen, Request
from urllib.error import HTTPError, URLError
from http.client import HTTPException

url = "http://127.0.0.1:28081"


def call(route="status", data=None):
    req = Request(
        url + "/" + route,
        None if data is None else json.dumps(data).encode(),
        {"Origin": url, "Content-Type": "application/json"},
    )
    with urlopen(req, timeout=20) as r:
        return json.load(r)


def wait(check, timeout=160):
    end = time.monotonic() + timeout
    state = None
    while time.monotonic() < end:
        try:
            state = call()
            if check(state):
                return state
        except (URLError, HTTPException, OSError):
            pass
        time.sleep(2)
    raise AssertionError(state)


def broker():
    with socket.create_connection(("127.0.0.1", 28083), 8) as s:
        io = s.makefile("rb")
        s.sendall(b"\x10\x0f\x00\x04MQTT\x04\x02\x00\x1e\x00\x03lab")
        assert io.read(4) == b"\x20\x02\x00\x00"
        s.sendall(b"\x82\x08\x00\x01\x00\x03lab\x00")
        assert io.read(5) == b"\x90\x03\x00\x01\x00"
        pub = b"\x30\x07\x00\x03labok"
        s.sendall(pub)
        assert io.read(len(pub)) == pub
    print("Mosquitto subscribe and publish passed")


def check():
    state = wait(lambda s: s["fixture"])
    original = state["config"]
    print("Boot", state["slot"], state["network"], state["address"])
    cfg = dict(
        original,
        mode="tcp",
        port="/tmp/test-radio",
        local=True,
        network="static",
        address="10.0.2.25",
        topic="probe",
        password="disposable",
    )
    print(call("apply", cfg))
    state = wait(lambda s: s["broker"] == "Online" and s["phase"] == "Listening", 20)
    assert "disposable" not in json.dumps(state)
    print(call("test", cfg))
    broker()
    with socket.create_connection(("127.0.0.1", 28084), 8) as conn:
        payload = bytes(range(256))
        conn.sendall(payload)
        assert conn.makefile("rb").read(256) == payload
    print("Serial loopback passed")
    backup = call("backup", {})
    assert backup["settings"] == cfg
    try:
        call(
            "restore",
            {"format": "soliobridge-2", "settings": dict(cfg, port="/etc/passwd"), "zigbee": None},
        )
        raise AssertionError("unsafe path accepted")
    except HTTPError as e:
        assert e.code == 400
    print(call("apply", dict(cfg, topic="changed", mode="setup")))
    print(call("restore", backup))
    assert call()["config"]["topic"] == "probe"
    print("Restore passed")
    print(call("apply", dict(cfg, mode="setup", port="/dev/ttyLAB")))
    print(call("crash", {}))
    wait(lambda s: s["restarts"] > 0, 30)
    print("Crash recovery passed")
    print(call("restore", backup))
    wait(lambda s: s["phase"] == "Listening", 20)
    print(call("shutdown", {}))


def after_reboot():
    state = wait(
        lambda s: s["fixture"] and s["broker"] == "Online" and s["phase"] == "Listening"
    )
    assert state["network"] == "static" and state["address"] == "10.0.2.25"
    assert state["config"]["topic"] == "probe"
    print("Persistent restore", state["slot"], state["build"])
    broker()
    try:
        call(
            "test",
            dict(
                state["config"],
                local=False,
                server="mqtt://127.0.0.1:29999",
                password="",
            ),
        )
    except HTTPError as e:
        assert e.code == 422
        print("Offline broker handled")
    else:
        raise AssertionError("Expected refusal")
    print(call("shutdown", {}))


if __name__ == "__main__":
    if "--after-reboot" in sys.argv:
        after_reboot()
    else:
        check()

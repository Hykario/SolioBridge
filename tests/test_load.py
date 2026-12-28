"""Exercise Mosquitto and a binary serial echo link concurrently in the isolated lab."""

from test_gateway import call
import socket
import time
import argparse


def run(seconds):
    state = call()
    assert (
        state["fixture"]
        and state["phase"] == "Listening"
        and state["broker"] == "Online"
    )
    with (
        socket.create_connection(("127.0.0.1", 28083), 8) as s,
        socket.create_connection(("127.0.0.1", 28084), 8) as radio,
    ):
        m = s.makefile("rb")
        r = radio.makefile("rb")
        s.sendall(b"\x10\x0f\x00\x04MQTT\x04\x02\x00\x1e\x00\x03lab")
        assert m.read(4) == b"\x20\x02\x00\x00"
        s.sendall(b"\x82\x08\x00\x01\x00\x03lab\x00")
        assert m.read(5) == b"\x90\x03\x00\x01\x00"
        start = time.monotonic()
        count = 0
        while time.monotonic() - start < seconds:
            packet = b"\x30\x09\x00\x03lab" + count.to_bytes(4, "big")
            buf = bytes(range(256)) + packet
            radio.sendall(buf)
            s.sendall(packet)
            assert m.read(len(packet)) == packet
            assert r.read(len(buf)) == buf
            count += 1
            if count % 100 == 0:
                print("Completed", count)
            time.sleep(0.095)
        final = call()
        assert final["brokerRestarts"] == state["brokerRestarts"]
        assert (
            final["uptime"] >= state["uptime"] and final["phase"] == "Client attached"
        )
        print(
            f"PASS {count} messages and {count * len(buf)} serial bytes in {time.monotonic() - start:.1f} seconds"
        )


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--seconds", type=int, default=120)
    args = cli.parse_args()
    if args.seconds < 1:
        cli.error("Expected positive duration")
    run(args.seconds)

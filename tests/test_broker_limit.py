"""Force repeated broker faults only on a running, idle QEMU test fixture."""

from test_gateway import call, wait, broker


def exercise():
    state = call()
    assert (
        state["fixture"]
        and state["phase"] == "Listening"
        and state["broker"] == "Online"
    )
    # Reset the retry count, regardless of earlier fixture exercises.
    call("restart", {})
    state = wait(lambda s: s["phase"] == "Listening" and s["broker"] == "Online", 20)
    for n, delay in enumerate((3, 10, 30), 1):
        call("broker-crash", {})
        wait(lambda s: s["broker"] == "Retrying", 8)
        wait(
            lambda s, attempt=n: s["broker"] == "Online"
            and s["brokerRestarts"] == state["brokerRestarts"] + attempt,
            delay + 18,
        )
        print(f"Recovered after crash {n}", flush=True)
    call("broker-crash", {})
    failed = wait(lambda s: s["broker"] == "Failed", 10)
    assert failed["brokerRestarts"] == state["brokerRestarts"] + 3
    call("restart", {})
    wait(lambda s: s["phase"] == "Listening" and s["broker"] == "Online", 20)
    broker()
    print("Retry cap and manual recovery passed")


if __name__ == "__main__":
    exercise()

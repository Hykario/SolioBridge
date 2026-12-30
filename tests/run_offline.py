"""Run offline unittest discovery with independent disk simulations in parallel."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import io
import os
from pathlib import Path
import sys
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

# Each of these cases owns its temporary disk and files. Keep other fixtures
# together, including tests which use shared ports or module-level state.
ISOLATED = ("test_bridge_clone.", "test_bridge_flash.", "test_bridge_p8_writer.")


def cases(suite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from cases(item)
        else:
            yield item


def run(suite):
    if isinstance(suite, str):
        suite = unittest.defaultTestLoader.loadTestsFromName(suite)
    log = io.StringIO()
    result = unittest.TextTestRunner(stream=log, verbosity=0).run(suite)
    if not result.wasSuccessful():
        print(log.getvalue(), file=sys.stderr, flush=True)
    return result.testsRun, len(result.skipped), result.wasSuccessful()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bridge", action="store_true", help="run only test_bridge*.py")
    args = parser.parse_args()
    start = time.monotonic()
    pattern = "test_bridge*.py" if args.bridge else "test*.py"
    suite = unittest.defaultTestLoader.discover(str(ROOT / "tests"), pattern)
    expected = suite.countTestCases()
    serial = unittest.TestSuite()
    parallel = []
    for test in cases(suite):
        if test.id().startswith(ISOLATED):
            parallel.append(test.id())
        else:
            serial.addTest(test)
    with ProcessPoolExecutor(max_workers=min(4, os.cpu_count() or 1)) as pool:
        pending = [pool.submit(run, name) for name in parallel]
        results = [run(serial), *(task.result() for task in pending)]
    count = sum(n for n, _, _ in results)
    skipped = sum(n for _, n, _ in results)
    print(f"Ran {count} of {expected} tests in {time.monotonic() - start:.1f}s (skipped={skipped})")
    return 0 if count == expected > 0 and all(ok for _, _, ok in results) else 1


if __name__ == "__main__":
    sys.exit(main())

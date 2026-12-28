"""Render fixed prompts locally with CMU Flite's built-in US English SLT voice.

Run with --cache-only on an online host first for a disconnected build.
The private image receives only PCM, never the synthesizer or its voice data.
"""

from array import array
import hashlib
from math import isqrt
import os
from pathlib import Path
import platform
import subprocess
import sys
import tempfile
import urllib.request
import wave

RATE = 16000
BLOCK = RATE // 100
LEVEL = 6500  # Active speech target before limiting and DAC attenuation.
LIMIT = 28000
CACHE = Path(__file__).resolve().parents[1] / "dev/work/linux"
# SHA-256 from the signed Ubuntu 24.04 amd64 package indexes. Flite's
# permissive license and credits are in the package's doc/flite/copyright.
PACKAGES = {
    "universe/f/flite/flite_2.2-6build3_amd64.deb": "dd2d82e3964fe34cd2780e154b9daf8d6cf1d0411caf914c253c0a579825d13c",
    "universe/f/flite/libflite1_2.2-6build3_amd64.deb": "367f1d0da5cd38759a0515eafc27aa133b2d7bf99308cac34831df0212e96b75",
    "main/a/alsa-lib/libasound2t64_1.2.11-1build2_amd64.deb": "c2f0caa30869876791ba349bef4907d5cfec47b8cfd1ae9889a05dce0feb7c39",
}
PROMPTS = {
    "new": "Open the bridge in your browser.",
    "pending": "Press the button to approve this browser.",
    "claimed": "Now set your password.",
    "holding": "Keep holding for factory reset.",
    "release": "Release. Press once to confirm factory reset.",
    "cancelled": "Reset cancelled.",
    "resetting": "Resetting the bridge.",
    "failed": "Reset failed.",
}


def package(path, digest):
    dest = CACHE / Path(path).name
    if dest.exists():
        payload = dest.read_bytes()
    else:
        with urllib.request.urlopen(
            "https://archive.ubuntu.com/ubuntu/pool/" + path, timeout=60
        ) as f:
            payload = f.read()
    if hashlib.sha256(payload).hexdigest() != digest:
        raise ValueError(f"Incorrect package digest for {dest.name}")
    if not dest.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(payload)
    return dest


def render(tool, message, output):
    source = tool / "voice.wav"
    subprocess.run(
        [tool / "usr/bin/flite", "-voice", "slt", "-t", message, "-o", source],
        env={"LD_LIBRARY_PATH": str(tool / "usr/lib/x86_64-linux-gnu"), "LC_ALL": "C"},
        check=True,
    )
    with wave.open(str(source), "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (
            RATE,
            1,
            2,
        ):
            raise ValueError("Unexpected speech format")
        samples = array("h", wav.readframes(wav.getnframes()))
    if sys.byteorder == "big":
        samples.byteswap()
    peak = max(map(abs, samples), default=0)
    if peak < 256 or not RATE // 2 < len(samples) < RATE * 4:
        raise ValueError(f"Check the duration and level of {message}")

    # Ignore leading and trailing silence when matching speech loudness.
    # Limit gain using adjacent peaks with 10 ms lookahead and 80 ms release.
    # Interpolating between safe neighboring gains avoids hard clipping.
    blocks = [samples[i:i + BLOCK] for i in range(0, len(samples), BLOCK)]
    peaks = [max(map(abs, part)) for part in blocks]
    active = [s for part, high in zip(blocks, peaks) if high * 32 > peak for s in part]
    rms = isqrt(sum(x * x for x in active) // len(active))
    base = LEVEL * 65536 // max(1, rms)
    gains = []
    for i in range(len(blocks) + 1):
        highest = max(peaks[max(0, i - 2):i + 2])
        gain = min(base, LIMIT * 65536 // max(1, highest))
        if gains and gain > gains[-1]:
            gain = gains[-1] + (gain - gains[-1]) // 8
        gains.append(gain)
    previous = 0
    frames = array("h")
    for i, sample in enumerate(samples):
        block, offset = divmod(i, BLOCK)
        gain = (gains[block] * (BLOCK - offset) + gains[block + 1] * offset) // BLOCK
        fade = min(i, len(samples) - 1 - i, BLOCK)
        value = sample * gain * fade // (65536 * BLOCK)
        if abs(value) > LIMIT:
            raise ValueError("Exceeded the speech peak limit")
        if i:
            a = (2 * previous + value) // 3
            b = (previous + 2 * value) // 3
            frames.extend((a, a, b, b))
        frames.extend((value, value))
        previous = value
    if sys.byteorder == "big":
        frames.byteswap()
    with wave.open(str(output), "wb") as wav:
        wav.setparams((2, 2, 48000, 0, "NONE", "NONE"))
        wav.writeframes(frames.tobytes())


def render_prompts(out):
    if platform.machine() != "x86_64" or sys.platform != "linux":
        raise SystemExit(
            "Build speech on x86_64 Linux or WSL with glibc 2.38+ and dpkg-deb."
        )
    with tempfile.TemporaryDirectory() as tmp:
        for path, digest in PACKAGES.items():
            subprocess.run(["dpkg-deb", "-x", package(path, digest), tmp], check=True)
        out.mkdir()
        for name, message in PROMPTS.items():
            render(Path(tmp), message, out / f"{name}.wav")


def main():
    if sys.argv[1:] == ["--cache-only"]:
        for path, digest in PACKAGES.items():
            package(path, digest)
        return
    if sys.argv[1:] or os.geteuid() == 0 or not Path("etc/bridge-stock-root").is_file():
        raise SystemExit("Run inside the extracted Bridge-MT root as a regular user.")
    render_prompts(Path("usr/lib/bridge/voice"))


if __name__ == "__main__":
    main()

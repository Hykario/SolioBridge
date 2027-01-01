"""Build the speaker WAVs offline. Only --record needs Kokoro and ONNX Runtime."""

from array import array
import hashlib
import json
import os
from pathlib import Path
import sys
import wave

SOURCE = Path(__file__).resolve().with_name("voice")
# Fixed US English pronunciations for Kokoro v1.0, Heart (af_heart).
PROMPTS = {
    "new": "tə ɡɛt stˈɑɹɾᵻd, ˈOpᵊn ðə bɹˈɪʤ ɪn jəɹ bɹˈWzəɹ.",
    "pending": "pɹˈɛs ðə bˈʌʔn tə əpɹˈuv ðɪs bɹˈWzəɹ.",
    "claimed": "nˈW sˈɛt jəɹ pˈæswˌɜɹd.",
    "holding": "kˈip hˈOldɪŋ fəɹ fˈæktəɹi ɹisˈɛt.",
    "release": "ɹəlˈis. pɹˈɛs wˈʌns tə kənfˈɜɹm fˈæktəɹi ɹisˈɛt.",
    "cancelled": "ɹisˈɛt kˈænsəld.",
    "resetting": "ɹisˈɛɾɪŋ ðə bɹˈɪʤ.",
    "failed": "ɹisˈɛt fˈAld.",
    "address": "jəɹ ˌI pˈi ədɹˈɛs ɪz:",
    "offline": "nˈO ˌI pˈi ədɹˈɛs ɪz əvˈAləbᵊl jˈɛt.",
    "dot": "dˈɑt.",
    "0": "zˈɪɹO.",
    "1": "wˈʌn.",
    "2": "tˈu.",
    "3": "θɹˈi.",
    "4": "fˈɔɹ.",
    "5": "fˈIv.",
    "6": "sˈɪks.",
    "7": "sˈɛvən.",
    "8": "ˈAt.",
    "9": "nˈIn.",
}


def record(model):
    """Refresh the reviewed mono sources only when editing the spoken lines."""
    import numpy as np
    import onnxruntime as ort

    for path, digest in {
        "model.onnx": "8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb",
        "af_heart.bin": "d583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b",
        "tokenizer.json": "77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34",
    }.items():
        with (model / path).open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != digest:
                raise ValueError(f"Unexpected Kokoro file: {path}")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(str(model / "model.onnx"), options, providers=["CPUExecutionProvider"])
    style = np.fromfile(model / "af_heart.bin", dtype="<f4").reshape(-1, 1, 256)
    vocab = json.loads((model / "tokenizer.json").read_text(encoding="utf8"))["model"]["vocab"]
    SOURCE.mkdir(exist_ok=True)
    for name, prompt in PROMPTS.items():
        token = name.isdigit() or name == "dot"
        # Heart adds a trailing sound to these digits in isolation. Give them
        # a following word and cut in the quiet interval before that word.
        contextual = name in {"1", "5", "6"}
        line = prompt + " " + PROMPTS["0"] if contextual else prompt
        speed = .98 if contextual else 1.1 if token else .99
        ids = [vocab[c] for c in line]
        samples = session.run(None, {
            "input_ids": np.array([[0, *ids, 0]], dtype=np.int64),
            "style": style[len(ids)],
            "speed": np.array([speed], dtype=np.float32),
        })[0].flatten()
        active = np.flatnonzero(abs(samples) > .008 * abs(samples).max())
        before, after = (480, 1080) if token else (2200, 4200)
        end = active[-1] + after
        if contextual:
            gaps = np.diff(active)
            i = np.argmax(gaps * (active[:-1] > active[0] + 9000))
            if gaps[i] < 200 or active[i] - active[0] > 14000:
                raise ValueError(f"Check the word boundary for {name}")
            end = active[i] + min(after, gaps[i] // 2)
        x = samples[max(0, active[0] - before):end]
        x[:240] *= np.linspace(0, 1, 240)
        x[-480:] *= np.linspace(1, 0, 480)
        x *= min(26000 / abs(x).max(), 4750 / np.sqrt(np.mean(x*x)))
        with wave.open(str(SOURCE / f"{name}.wav"), "wb") as wav:
            wav.setparams((1, 2, 24000, 0, "NONE", "NONE"))
            wav.writeframes(x.round().astype("<i2").tobytes())
        print(name, round(len(x) / 24000, 2))


def render_prompts(out):
    out.mkdir()
    for name in PROMPTS:
        with wave.open(str(SOURCE / f"{name}.wav"), "rb") as wav:
            if wav.getparams()[:3] != (1, 2, 24000):
                raise ValueError(f"Unexpected recording format: {name}")
            samples = array("h", wav.readframes(wav.getnframes()))
        if sys.byteorder == "big":
            samples.byteswap()
        if not 2400 < len(samples) < 96000 or not 256 <= max(map(abs, samples)) <= 28000:
            raise ValueError(f"Check the duration and level of {name}")
        # Double the sample rate with cubic interpolation, then mirror both channels.
        frames = array("h")
        samples.insert(0, 0)
        samples.extend((0, 0))
        for a, b, c, d in zip(samples, samples[1:], samples[2:], samples[3:], strict=False):
            mid = max(-28000, min(28000, (9 * (b + c) - a - d) // 16))
            frames.extend((b, b, mid, mid))
        if sys.byteorder == "big":
            frames.byteswap()
        with wave.open(str(out / f"{name}.wav"), "wb") as wav:
            wav.setparams((2, 2, 48000, 0, "NONE", "NONE"))
            wav.writeframes(frames.tobytes())


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--record":
        record(Path(sys.argv[2]))
    elif len(sys.argv) == 1 and Path("etc/bridge-stock-root").is_file() and os.geteuid() != 0:
        render_prompts(Path("usr/lib/bridge/voice"))
    else:
        raise SystemExit("Run in the extracted root as a regular user, or pass --record MODEL_DIR.")

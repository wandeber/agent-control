# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["mlx-qwen3-asr==0.4.4"]
# ///
"""Transcribe mono 16 kHz PCM for the local Agent Control server."""

import contextlib
import json
import struct
import sys
from pathlib import Path

MODEL = "Qwen/Qwen3-ASR-0.6B"
REVISION = "5eb144179a02acc5e5ba31e748d22b0cf3e303b0"
MODEL_FILES = [
    "chat_template.json",
    "config.json",
    "generation_config.json",
    "merges.txt",
    "model.safetensors",
    "preprocessor_config.json",
    "tokenizer_config.json",
    "vocab.json",
]
SAMPLE_RATE = 16_000
MAX_PCM_BYTES = 5 * 60 * SAMPLE_RATE * 2


def model_path():
    from huggingface_hub import snapshot_download
    from huggingface_hub.errors import LocalEntryNotFoundError

    try:
        cached = Path(snapshot_download(MODEL, revision=REVISION, local_files_only=True))
        if all((cached / name).is_file() for name in MODEL_FILES):
            return str(cached)
    except LocalEntryNotFoundError:
        pass

    return snapshot_download(MODEL, revision=REVISION, allow_patterns=MODEL_FILES)


def main():
    # Keep library output off the line-delimited JSON response stream.
    output = sys.stdout
    source = sys.stdin.buffer

    def send(message):
        print(json.dumps(message, ensure_ascii=False), file=output, flush=True)

    with contextlib.redirect_stdout(sys.stderr):
        import mlx.core as mx
        import numpy as np
        from mlx_qwen3_asr import Session

        session = Session(model=model_path(), dtype=mx.float16)
        send({"ready": True})
        while header := source.read(4):
            (length,) = struct.unpack(">I", header)
            if not 0 < length <= MAX_PCM_BYTES or length % 2:
                return
            pcm = source.read(length)
            if len(pcm) != length:
                return
            try:
                audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
                result = session.transcribe((audio, SAMPLE_RATE), return_timestamps=False)
                send({"text": result.text.strip()})
            except Exception:
                send({"error": "transcription_failed"})


if __name__ == "__main__":
    main()

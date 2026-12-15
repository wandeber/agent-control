# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["faster-whisper==1.2.1"]
# ///
"""Transcribe mono 16 kHz PCM with Whisper on Windows CPUs."""

import contextlib
import json
import os
import struct
import sys
from pathlib import Path

MODEL = "Systran/faster-whisper-base"
REVISION = "ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66"
MODEL_FILES = ["config.json", "model.bin", "tokenizer.json", "vocabulary.txt"]
MAX_PCM_BYTES = 5 * 60 * 16_000 * 2


def model_path():
    from huggingface_hub import snapshot_download
    from huggingface_hub.errors import LocalEntryNotFoundError

    try:
        cached = Path(snapshot_download(MODEL, revision=REVISION, local_files_only=True))
        if all((cached / name).is_file() for name in MODEL_FILES):
            return str(cached)
    except LocalEntryNotFoundError:
        pass
    return snapshot_download(MODEL, revision=REVISION, allow_patterns=MODEL_FILES, token=False)


def main():
    output = sys.stdout
    output.reconfigure(encoding="utf-8")
    source = sys.stdin.buffer

    def send(message):
        print(json.dumps(message, ensure_ascii=False), file=output, flush=True)

    # Keep library output off the line-delimited JSON response stream.
    with contextlib.redirect_stdout(sys.stderr):
        import numpy as np
        from faster_whisper import WhisperModel

        model = WhisperModel(
            model_path(), device="cpu", compute_type="int8",
            cpu_threads=min(os.cpu_count() or 1, 4), local_files_only=True,
        )
        send({"ready": True})
        while header := source.read(4):
            if len(header) != 4:
                return
            (length,) = struct.unpack(">I", header)
            if not 0 < length <= MAX_PCM_BYTES or length % 2:
                return
            pcm = source.read(length)
            if len(pcm) != length:
                return
            try:
                audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
                segments, _ = model.transcribe(audio, beam_size=1, vad_filter=True)
                send({"text": "".join(segment.text for segment in segments).strip()})
            except Exception:
                send({"error": "transcription_failed"})


if __name__ == "__main__":
    main()

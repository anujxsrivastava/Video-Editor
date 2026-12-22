"""Convert a browser-recorded local microphone take into a project WAV."""

from __future__ import annotations

import subprocess
from pathlib import Path

from poc.ingest.normalize import FFMPEG_EXE, FFMPEG_NETWORK_SAFE


MAX_RECORDING_BYTES = 24 * 1024 * 1024
MAX_RECORDING_SECONDS = 300
RECORDING_FORMATS = {"audio/webm": "matroska", "audio/ogg": "ogg", "audio/mp4": "mov", "audio/wav": "wav"}


def normalize_recording(source: Path, output: Path, media_type: str) -> None:
    media_type = media_type.split(";", 1)[0].lower().strip()
    if media_type not in RECORDING_FORMATS:
        raise ValueError("Unsupported microphone recording format")
    cmd = [FFMPEG_EXE, "-y", "-hide_banner", "-loglevel", "error", *FFMPEG_NETWORK_SAFE[1:],
           "-f", RECORDING_FORMATS[media_type], "-i", str(source), "-map", "0:a:0", "-vn",
           "-t", str(MAX_RECORDING_SECONDS), "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", str(output)]
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if result.returncode:
        raise ValueError("The microphone recording could not be decoded")

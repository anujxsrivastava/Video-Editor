"""Offline timed speech transcription using a locally configured whisper.cpp CLI."""

from __future__ import annotations

import os
import re
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

from poc.ingest.normalize import FFMPEG_EXE, FFMPEG_NETWORK_SAFE
from poc.models import get_model_path


@dataclass(frozen=True)
class Caption:
    start_ms: int
    end_ms: int
    text: str


_TIME = re.compile(r"^(\d{2,}):(\d{2}):(\d{2})[,.](\d{3})$")


def _millisecond(value: str) -> int:
    match = _TIME.fullmatch(value.strip())
    if match is None:
        raise ValueError(f"Invalid subtitle timestamp: {value!r}")
    hours, minutes, seconds, fraction = map(int, match.groups())
    if minutes >= 60 or seconds >= 60:
        raise ValueError("Invalid subtitle timestamp")
    return (hours * 3600 + minutes * 60 + seconds) * 1000 + fraction


def parse_srt(text: str, *, duration_ms: int) -> list[Caption]:
    """Parse UTF-8 SRT, clipping timestamps to the transcription range."""
    captions = []
    previous_end = 0
    for block in re.split(r"\n\s*\n", text.replace("\r\n", "\n").strip().lstrip("\ufeff")):
        if not block.strip():
            continue
        lines = block.splitlines()
        if lines[0].strip().isdigit():
            lines = lines[1:]
        if not lines or "-->" not in lines[0]:
            raise ValueError("Invalid subtitle cue")
        start, end = lines[0].split("-->", 1)
        start_ms = max(previous_end, _millisecond(start))
        end_ms = min(duration_ms, _millisecond(end))
        words = "\n".join(line.strip() for line in lines[1:] if line.strip())
        if words and end_ms > start_ms:
            captions.append(Caption(start_ms, end_ms, words))
            previous_end = end_ms
    return captions


def whisper_paths(data_dir: Path) -> tuple[Path, Path]:
    folder = data_dir / "speech"
    binary = folder / ("whisper-cli.exe" if os.name == "nt" else "whisper-cli")
    executable = Path(os.environ.get("OFFLINE_EDITOR_WHISPER_EXECUTABLE", str(binary))).resolve()
    registry = Path(os.environ.get("OFFLINE_EDITOR_SPEECH_REGISTRY", str(folder / "registry.json"))).resolve()
    if not executable.is_file():
        raise ValueError("Install whisper.cpp locally in the speech folder or set OFFLINE_EDITOR_WHISPER_EXECUTABLE")
    model = get_model_path("whisper", registry)
    return executable, model


def transcribe_clip(source: Path, *, source_in_ms: int, source_out_ms: int, duration_ms: int,
                    playback_rate: float, data_dir: Path) -> list[Caption]:
    if not 0 < duration_ms <= 300000:
        raise ValueError("Transcribe a clip of up to five minutes at a time")
    executable, model = whisper_paths(data_dir)
    with tempfile.TemporaryDirectory(prefix="caption-") as temporary:
        folder = Path(temporary)
        wav = folder / "speech.wav"
        output = folder / "captions"
        decode = subprocess.run([FFMPEG_EXE, "-y", "-hide_banner", "-loglevel", "error", *FFMPEG_NETWORK_SAFE[1:],
                                 "-ss", str(source_in_ms / 1000), "-t", str((source_out_ms - source_in_ms) / 1000),
                                 "-i", str(source), "-map", "0:a:0", "-vn", "-af", f"atempo={playback_rate:.12g}",
                                 "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", str(wav)],
                                capture_output=True, timeout=120)
        if decode.returncode:
            raise ValueError("This clip has no readable speech audio")
        result = subprocess.run([str(executable), "--model", str(model), "--file", str(wav),
                                 "--language", "auto", "--no-gpu", "--output-srt", "--output-file", str(output)],
                                capture_output=True, timeout=600, cwd=executable.parent)
        if result.returncode:
            raise ValueError("Local Whisper transcription failed")
        subtitles = output.with_suffix(".srt")
        if not subtitles.is_file():
            raise ValueError("Local Whisper did not return timed captions")
        return parse_srt(subtitles.read_text(encoding="utf-8-sig"), duration_ms=duration_ms)

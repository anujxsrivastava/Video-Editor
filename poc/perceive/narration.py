"""Offline narration using Windows' installed desktop speech voices."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path


_VOICES = """
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $voices = @($synth.GetInstalledVoices() | Where-Object Enabled | ForEach-Object {
        @{ name = $_.VoiceInfo.Name; culture = $_.VoiceInfo.Culture.Name }
    })
    ConvertTo-Json -InputObject $voices -Compress
} finally { $synth.Dispose() }
"""

_SPEAK = """
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $synth.SelectVoice($request.voice)
    $synth.SetOutputToWaveFile($request.output)
    $synth.Speak($request.text)
} finally { $synth.Dispose() }
"""


def _run(script: str, request: dict | None = None) -> str:
    if sys.platform != "win32":
        raise ValueError("Local system narration is available on Windows")
    result = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
                            input=json.dumps(request) if request is not None else "", encoding="utf-8",
                            capture_output=True, timeout=120)
    if result.returncode:
        raise ValueError("Windows speech synthesis failed. Check that the selected desktop voice is installed.")
    return result.stdout.strip().lstrip("\ufeff")


def installed_voices() -> list[dict[str, str]]:
    if sys.platform != "win32":
        return []
    return json.loads(_run(_VOICES))


def synthesize_narration(text: str, voice: str, output: Path) -> None:
    if not text.strip() or len(text) > 5000:
        raise ValueError("Narration requires between 1 and 5000 characters")
    if voice not in {item["name"] for item in installed_voices()}:
        raise ValueError("Choose an installed Windows desktop voice")
    _run(_SPEAK, {"text": text, "voice": voice, "output": str(output.resolve())})
    if not output.is_file() or output.stat().st_size <= 44:
        raise ValueError("The desktop voice produced no audio")

import hashlib
import json
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient
import pytest

from poc.perceive import captions
from poc.models import ModelRegistryError
from poc.server.app import create_app
import poc.server.app as server


FIX = Path(__file__).parent / "fixtures" / "ingest"
HEADERS = {"X-Editor-Token": "t"}


def test_srt_parser_keeps_multiline_text_and_bounds():
    text = "1\n00:00:00,000 --> 00:00:01,200\nHello\nworld\n\n2\n00:00:01,100 --> 00:00:03,000\nनमस्ते\n"
    assert captions.parse_srt(text, duration_ms=2000) == [
        captions.Caption(0, 1200, "Hello\nworld"), captions.Caption(1200, 2000, "नमस्ते")]
    with pytest.raises(ValueError, match="timestamp"):
        captions.parse_srt("1\ninvalid --> 00:00:01,000\nWords", duration_ms=1000)


def test_local_transcription_checks_model_and_reads_cli_output(tmp_path, monkeypatch):
    engine = tmp_path / "whisper-cli.exe"
    engine.write_bytes(b"test executable")
    model = tmp_path / "model.bin"
    model.write_bytes(b"registered test model")
    registry = tmp_path / "registry.json"
    registry.write_text(json.dumps([{"id": "whisper", "file": model.name, "licence": "MIT",
                                     "sha256": hashlib.sha256(model.read_bytes()).hexdigest(), "size_bytes": model.stat().st_size}]))
    monkeypatch.setenv("OFFLINE_EDITOR_WHISPER_EXECUTABLE", str(engine))
    monkeypatch.setenv("OFFLINE_EDITOR_SPEECH_REGISTRY", str(registry))
    real_run = captions.subprocess.run

    def run(cmd, **kwargs):
        if cmd[0] == str(engine):
            assert "--no-gpu" in cmd and "--output-srt" in cmd
            assert cmd[cmd.index("--model") + 1] == str(model)
            Path(cmd[cmd.index("--output-file") + 1]).with_suffix(".srt").write_text(
                "1\n00:00:00,100 --> 00:00:00,700\nHello\n", encoding="utf-8")
            return SimpleNamespace(returncode=0)
        return real_run(cmd, **kwargs)

    monkeypatch.setattr(captions.subprocess, "run", run)
    result = captions.transcribe_clip(FIX / "voice.wav", source_in_ms=0, source_out_ms=1000,
                                     duration_ms=1000, playback_rate=1, data_dir=tmp_path)
    assert result == [captions.Caption(100, 700, "Hello")]
    model.write_bytes(b"tampered")
    with pytest.raises(ModelRegistryError):
        captions.whisper_paths(tmp_path)


def test_caption_api_returns_timed_proposal_without_saving(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "transcribe_clip", lambda *args, **kwargs: [captions.Caption(50, 700, "Hello")])
    app = create_app(data_dir=tmp_path, token="t", allowed_hosts=("testserver",))
    with TestClient(app) as client:
        pid = client.post("/api/projects", json={"name": "Captions"}, headers=HEADERS).json()["project_id"]
        aid = client.post(f"/api/projects/{pid}/assets", json={"paths": [str(FIX / "voice.wav")]}, headers=HEADERS).json()["assets"][0]["asset_id"]
        timeline_url = f"/api/projects/{pid}/timeline"
        document = client.get(timeline_url, headers=HEADERS).json()
        document["timeline"]["clips"] = [{"clip_id": "voice", "asset_id": aid, "track_id": "voice", "start_tick": 0,
                                             "duration_ticks": 1000, "source_in_ms": 0, "source_out_ms": 1000}]
        saved = client.put(timeline_url, headers=HEADERS, json={"base_revision": document["revision"], "timeline": document["timeline"]}).json()
        url = f"/api/projects/{pid}/captions"
        response = client.post(url, headers=HEADERS, json={"clip_id": "voice", "base_revision": saved["revision"]})
        assert response.json()["captions"] == [{"start_ms": 50, "end_ms": 700, "text": "Hello"}]
        assert client.get(timeline_url, headers=HEADERS).json()["revision"] == saved["revision"]
        assert client.post(url, headers=HEADERS, json={"clip_id": "voice", "base_revision": 0}).status_code == 409

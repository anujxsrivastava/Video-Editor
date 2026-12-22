import sys
import wave

from fastapi.testclient import TestClient
import pytest

from poc.perceive.narration import installed_voices, synthesize_narration
from poc.server.app import create_app


@pytest.mark.skipif(sys.platform != "win32", reason="Windows desktop voice engine")
def test_installed_desktop_voice_generates_playable_narration(tmp_path):
    voices = installed_voices()
    if not voices:
        pytest.skip("no desktop voices installed")
    output = tmp_path / "speech.wav"
    synthesize_narration("This is an offline narration test.", voices[0]["name"], output)
    with wave.open(str(output), "rb") as audio:
        assert audio.getnframes() > audio.getframerate() / 2


def test_narration_api_imports_and_preserves_script(tmp_path, monkeypatch):
    import poc.server.app as server

    def fake_speak(text, voice, output):
        assert text == "Sample script" and voice == "Local voice"
        with wave.open(str(output), "wb") as audio:
            audio.setparams((1, 2, 16000, 16000, "NONE", "not compressed"))
            audio.writeframes(b"\0\0" * 16000)

    monkeypatch.setattr(server, "installed_voices", lambda: [{"name": "Local voice", "culture": "en-US"}])
    monkeypatch.setattr(server, "synthesize_narration", fake_speak)
    app = create_app(data_dir=tmp_path, token="t", allowed_hosts=("testserver",))
    headers = {"X-Editor-Token": "t"}
    with TestClient(app) as client:
        assert client.get("/api/narration/voices", headers=headers).json()["voices"][0]["name"] == "Local voice"
        pid = client.post("/api/projects", json={"name": "Narration"}, headers=headers).json()["project_id"]
        response = client.post(f"/api/projects/{pid}/narration", json={"text": "Sample script", "voice": "Local voice"}, headers=headers)
        assert response.status_code == 200, response.text
        asset = response.json()["assets"][0]
        assert asset["metadata"] == {"narration_voice": "Local voice", "narration_script": "Sample script"}
        reloaded = client.get(f"/api/projects/{pid}/assets", headers=headers).json()["assets"][0]
        assert reloaded["metadata"] == asset["metadata"]

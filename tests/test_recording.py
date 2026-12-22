from pathlib import Path

from fastapi.testclient import TestClient

from poc.server.app import create_app


FIX = Path(__file__).parent / "fixtures" / "ingest"
HEADERS = {"X-Editor-Token": "t", "Content-Type": "audio/wav"}


def test_microphone_recording_is_imported_as_local_audio(tmp_path):
    app = create_app(data_dir=tmp_path, token="t", allowed_hosts=("testserver",))
    with TestClient(app) as client:
        pid = client.post("/api/projects", json={"name": "Record"}, headers={"X-Editor-Token": "t"}).json()["project_id"]
        url = f"/api/projects/{pid}/recordings"
        wav = (FIX / "voice.wav").read_bytes()
        assert client.post(url, content=wav, headers={"Content-Type": "audio/wav"}).status_code == 401
        response = client.post(url, content=wav, headers=HEADERS)
        assert response.status_code == 200, response.text
        body = response.json()
        asset = next(item for item in body["assets"] if item["asset_id"] == body["asset_id"])
        assert asset["kind"] == "audio" and asset["duration_ms"] > 0
        source = tmp_path / "projects" / pid / "recordings" / asset["file_name"]
        assert source.is_file() and source.suffix == ".wav"
        assert client.get(f"/api/projects/{pid}/assets/{asset['asset_id']}/audio", headers=HEADERS).status_code == 200


def test_invalid_recording_leaves_no_audio_asset(tmp_path):
    app = create_app(data_dir=tmp_path, token="t", allowed_hosts=("testserver",))
    with TestClient(app) as client:
        pid = client.post("/api/projects", json={"name": "Record"}, headers={"X-Editor-Token": "t"}).json()["project_id"]
        url = f"/api/projects/{pid}/recordings"
        assert client.post(url, content=b"not audio", headers=HEADERS).status_code == 422
        assert client.post(url, content=b"", headers=HEADERS).status_code == 422
        assert client.post(url, content=b"text", headers={**HEADERS, "Content-Type": "text/plain"}).status_code == 415
        assert client.get(f"/api/projects/{pid}/assets", headers=HEADERS).json()["assets"] == []
        assert list((tmp_path / "projects" / pid / "recordings").glob("*.wav")) == []

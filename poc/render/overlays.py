"""Composite timed local image and video overlays with FFmpeg."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from PIL import Image, ImageOps

from poc.ingest.normalize import FFMPEG_EXE, FFMPEG_NETWORK_SAFE, build_normalize_filter, normalize_asset
from poc.render._process import run_ffmpeg_atomic
from poc.render.export import ExportProfile
from poc.timeline import MediaAsset


@dataclass(frozen=True)
class VisualOverlay:
    path: str
    kind: Literal["image", "video"]
    start_frame: int
    duration_frames: int
    source_in_ms: int
    playback_rate: float
    scale_x: float
    scale_y: float
    position_x: float
    position_y: float
    opacity: float
    crop: tuple[float, float, float, float] | None = None


def composite_overlays(base: Path, overlays: tuple[VisualOverlay, ...], directory: Path, *,
                       width: int, height: int, fps: int, duration_frames: int,
                       profile: ExportProfile, final_filter: str | None = None,
                       cancel: Callable[[], bool] | None = None) -> Path:
    """Composite in bounded batches, preserving the original timeline frame count."""
    current = base
    for offset in range(0, len(overlays), 8):
        batch = overlays[offset:offset + 8]
        cmd = [FFMPEG_EXE, "-y", *FFMPEG_NETWORK_SAFE[1:], "-i", str(current)]
        graph: list[str] = []
        previous = "0:v"
        for index, overlay in enumerate(batch, start=1):
            if cancel is not None and cancel():
                raise InterruptedError("render cancelled")
            duration = overlay.duration_frames / fps
            if overlay.kind == "image":
                # Pillow preserves a logo's alpha and applies its EXIF orientation once.
                image_path = directory / f"overlay_{offset + index}.png"
                with Image.open(overlay.path) as image:
                    ImageOps.exif_transpose(image).convert("RGBA").save(image_path)
                cmd.extend(["-loop", "1", "-framerate", str(fps), "-t", f"{duration:.12g}", "-i", str(image_path)])
                norm = "setsar=1"
            else:
                asset = MediaAsset(asset_id="overlay", kind="video", uri=overlay.path)
                norm = build_normalize_filter(normalize_asset(asset))
                cmd.extend(["-ss", f"{overlay.source_in_ms / 1000:.12g}",
                            "-t", f"{duration * overlay.playback_rate:.12g}", "-i", overlay.path])
            filters = [norm, f"setpts=(PTS-STARTPTS)/{overlay.playback_rate:.12g}", f"fps={fps}", "format=rgba"]
            if overlay.crop:
                x, y, w, h = overlay.crop
                filters.append(f"crop=max(1\\,iw*{w:.12g}):max(1\\,ih*{h:.12g}):iw*{x:.12g}:ih*{y:.12g}")
            box_width = max(2, round(width * overlay.scale_x))
            box_height = max(2, round(height * overlay.scale_y))
            filters.extend([f"scale={box_width}:{box_height}:force_original_aspect_ratio=decrease",
                            "setsar=1", f"colorchannelmixer=aa={overlay.opacity:.12g}",
                            "tpad=stop_mode=clone:stop_duration=1", f"trim=end_frame={overlay.duration_frames}",
                            f"setpts=PTS-STARTPTS+{overlay.start_frame}/{fps}/TB"])
            graph.append(f"[{index}:v]{','.join(filters)}[foreground{index}]")
            output = f"combined{index}"
            x = f"W*{0.5 + overlay.position_x:.12g}-w/2"
            y = f"H*{0.5 + overlay.position_y:.12g}-h/2"
            start = overlay.start_frame / fps
            end = (overlay.start_frame + overlay.duration_frames) / fps
            graph.append(f"[{previous}][foreground{index}]overlay=x={x}:y={y}:eof_action=pass:repeatlast=0:"
                         f"enable='gte(t,{start:.12g})*lt(t,{end:.12g})'[{output}]")
            previous = output
        if final_filter and offset + len(batch) == len(overlays):
            graph.append(f"[{previous}]{final_filter}[titled]")
            previous = "titled"
        out = directory / f"composited_{offset:04d}.mp4"
        cmd.extend(["-filter_complex_threads", "1", "-filter_complex", ";".join(graph),
                    "-map", f"[{previous}]", "-an", "-frames:v", str(duration_frames), "-r", str(fps),
                    "-c:v", "libx264", "-preset", profile.preset, "-crf", str(profile.crf),
                    *(["-maxrate", f"{profile.max_kbps}k", "-bufsize", f"{2 * profile.max_kbps}k"] if profile.max_kbps else []),
                    "-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709",
                    "-color_trc", "bt709", "-color_range", "tv", "-map_metadata", "-1",
                    "-movflags", "+faststart", str(out)])
        current = run_ffmpeg_atomic(cmd, out, cancel=cancel, label="visual overlay composition", cwd=directory)
    return current

"""Deterministic interpolation for clip zoom and position keyframes."""

from __future__ import annotations

from collections.abc import Sequence

from poc.timeline.schema import Transform, TransformKeyframe


def _interpolate(keyframes: Sequence[TransformKeyframe], field: str, progress: str) -> str:
    expression = f"{getattr(keyframes[-1], field):.12g}"
    for left, right in reversed(list(zip(keyframes, keyframes[1:]))):
        initial = getattr(left, field)
        difference = getattr(right, field) - initial
        ramp = f"({initial:.12g}+({difference:.12g})*({progress}-{left.progress:.12g})/{right.progress-left.progress:.12g})"
        expression = f"if(lt({progress},{right.progress:.12g}),{ramp},{expression})"
    return f"if(lte({progress},{keyframes[0].progress:.12g}),{getattr(keyframes[0], field):.12g},{expression})"


def build_keyframe_filter(keyframes: Sequence[TransformKeyframe], *, width: int, height: int,
                          clip_frames: int, left_handle_frames: int = 0) -> str:
    if not keyframes:
        return ""
    progress = f"min(max((n-{left_handle_frames})/{max(1, clip_frames-1)},0),1)"
    zoom = _interpolate(keyframes, "zoom", progress)
    x = _interpolate(keyframes, "position_x", progress)
    y = _interpolate(keyframes, "position_y", progress)
    return (f"scale=w='ceil({width}*({zoom})/2)*2':h='ceil({height}*({zoom})/2)*2':eval=frame,"
            f"crop={width}:{height}:'max(0,min(iw-{width},(iw-{width})/2-{width}*({x})))':"
            f"'max(0,min(ih-{height},(ih-{height})/2-{height}*({y})))'")


def build_static_transform(transform: Transform, *, width: int, height: int) -> str:
    """Scale and position a fitted frame over a black canvas."""
    filters = []
    if (transform.scale_x, transform.scale_y, transform.position_x, transform.position_y) != (1, 1, 0, 0):
        sw = max(2, round(width * transform.scale_x / 2) * 2)
        sh = max(2, round(height * transform.scale_y / 2) * 2)
        cw, ch = min(sw, width), min(sh, height)
        dx, dy = width * transform.position_x, height * transform.position_y
        cx = min(sw - cw, max(0, round((sw - cw) / 2 - dx)))
        cy = min(sh - ch, max(0, round((sh - ch) / 2 - dy)))
        px = min(width - cw, max(0, round((width - cw) / 2 + dx)))
        py = min(height - ch, max(0, round((height - ch) / 2 + dy)))
        filters.extend([f"scale={sw}:{sh}", f"crop={cw}:{ch}:{cx}:{cy}", f"pad={width}:{height}:{px}:{py}:black"])
    if transform.opacity != 1:
        filters.append(f"colorchannelmixer=rr={transform.opacity:.12g}:gg={transform.opacity:.12g}:bb={transform.opacity:.12g}")
    return ",".join(filters)

"""Metadata extraction and thumbnail planning. Uses ffprobe when present; otherwise a clearly labelled mock."""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

from .validation import ValidationError

MAX_DURATION_SECONDS = 12 * 3600


def parse_ffprobe(data: dict) -> dict:
    """Pure function over ffprobe's JSON output, so it can be tested without ffprobe or media."""
    video = next((s for s in data.get("streams", []) if s.get("codec_type") == "video"), None)
    if video is None:
        raise ValidationError("no video stream found")
    fmt = data.get("format", {})
    try:
        duration = float(fmt.get("duration") or video.get("duration"))
    except (TypeError, ValueError):
        raise ValidationError("duration is missing or unreadable") from None
    if not 0 < duration <= MAX_DURATION_SECONDS:
        raise ValidationError(f"duration {duration:.1f}s out of accepted range")
    width, height = int(video.get("width") or 0), int(video.get("height") or 0)
    if width < 16 or height < 16:
        raise ValidationError("video dimensions are implausible")
    bitrate = int(fmt.get("bit_rate") or video.get("bit_rate") or 0)
    return {
        "durationSeconds": round(duration, 3),
        "width": width,
        "height": height,
        "codec": video.get("codec_name", "unknown"),
        "bitrateKbps": bitrate // 1000,
    }


def probe_file(path: Path, timeout: int = 60) -> dict:
    if shutil.which("ffprobe") is None:
        # MOCK: documented stand-in so the pipeline runs without media tooling. Never used when ffprobe exists.
        return {"durationSeconds": 120.0, "width": 1280, "height": 720, "codec": "h264", "bitrateKbps": 2500, "mock": True}
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
            capture_output=True, text=True, timeout=timeout, check=True,
        ).stdout
    except subprocess.CalledProcessError as e:
        raise ValidationError("ffprobe could not read the file (corrupt or unsupported)") from e
    return parse_ffprobe(json.loads(out))


def plan_thumbnails(duration_seconds: float, count: int = 5) -> list[int]:
    """Evenly spaced timestamps in the middle of each segment, never at 0 or beyond the end."""
    if duration_seconds <= 0 or count < 1:
        raise ValidationError("cannot plan thumbnails")
    count = min(count, max(1, int(duration_seconds)))
    return [max(1, min(int((i + 0.5) * duration_seconds / count), int(duration_seconds) - 1 or 1)) for i in range(count)]


def make_thumbnails(src: Path, out_dir: Path, key_prefix: str, duration: float, count: int = 5) -> list[dict]:
    out_dir.mkdir(parents=True, exist_ok=True)
    have_ffmpeg = shutil.which("ffmpeg") is not None
    result = []
    for ts in plan_thumbnails(duration, count):
        name = f"t{ts}.jpg"
        target = out_dir / name
        if have_ffmpeg:
            subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", str(ts), "-i", str(src), "-frames:v", "1", "-vf", "scale=480:-2", str(target)],
                           check=True, timeout=60)
        else:
            target.write_bytes(b"MOCK-THUMBNAIL")  # MOCK placeholder; real JPEGs need ffmpeg
        result.append({"timestampSeconds": ts, "storageKey": f"{key_prefix}/{name}", "mock": not have_ffmpeg})
    return result

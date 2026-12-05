"""File validation: extension, declared MIME type, size and real container signature must all agree."""
from __future__ import annotations

ALLOWED = {
    "video/mp4": {".mp4"},
    "video/webm": {".webm"},
    "video/x-matroska": {".mkv"},
}
MAX_BYTES = 5 * 1024**3


class ValidationError(ValueError):
    """Permanent problem with the input; retrying will not help."""


def sniff_container(head: bytes) -> str | None:
    """Identify the container from the first bytes, ignoring what the filename claims."""
    if len(head) >= 12 and head[4:8] == b"ftyp":
        return "mp4"
    if head[:4] == b"\x1a\x45\xdf\xa3":  # EBML header: Matroska or WebM
        return "webm" if b"webm" in head[:64] else "mkv"
    return None


def validate_upload(filename: str, mime_type: str, size_bytes: int, head: bytes) -> str:
    ext = "." + filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if mime_type not in ALLOWED or ext not in ALLOWED[mime_type]:
        raise ValidationError(f"unsupported type {mime_type!r} / extension {ext!r}")
    if size_bytes <= 0 or size_bytes > MAX_BYTES:
        raise ValidationError("file size out of range")
    kind = sniff_container(head)
    if kind is None:
        raise ValidationError("file content is not a recognised video container")
    if f".{kind}" not in ALLOWED[mime_type]:
        raise ValidationError(f"content looks like {kind} but was declared as {mime_type}")
    return kind

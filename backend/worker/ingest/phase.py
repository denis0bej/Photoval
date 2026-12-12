"""Phase classification: EXIF date only (AGENTS.md §2), fallback upload time."""

from datetime import datetime
from zoneinfo import ZoneInfo

EXIF_FORMATS = ("%Y:%m:%d %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S")


def parse_exif_datetime(value: str | None, tz: str, offset: str | None = None) -> datetime | None:
    """EXIF DateTimeOriginal is naive local time. Use OffsetTimeOriginal (e.g. '+03:00') when present,
    otherwise assume the festival's timezone. Also accepts ISO strings (with or without offset)."""
    if not value:
        return None
    value = value.strip().replace("\x00", "")
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        dt = None
        for fmt in EXIF_FORMATS:
            try:
                dt = datetime.strptime(value[:19], fmt)
                break
            except ValueError:
                continue
        if dt is None:
            return None
    if dt.year < 2000:  # camera clock never set
        return None
    if dt.tzinfo is None:
        if offset:
            try:
                return datetime.fromisoformat(dt.isoformat() + offset.strip())
            except ValueError:
                pass
        dt = dt.replace(tzinfo=ZoneInfo(tz))
    return dt


def classify_phase(taken_at: datetime, start_at: datetime, end_at: datetime) -> str:
    if taken_at < start_at:
        return "pre"
    if taken_at > end_at:
        return "post"
    return "during"

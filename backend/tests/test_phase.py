from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from worker.ingest.phase import classify_phase, parse_exif_datetime

TZ = "Europe/Bucharest"
START = datetime(2026, 8, 6, 12, 0, tzinfo=ZoneInfo(TZ))
END = datetime(2026, 8, 9, 23, 59, tzinfo=ZoneInfo(TZ))


def test_exif_naive_uses_festival_timezone():
    dt = parse_exif_datetime("2026:08:06 11:30:00", TZ)
    assert dt.utcoffset().total_seconds() == 3 * 3600
    assert classify_phase(dt, START, END) == "pre"


def test_exif_offset_wins_over_festival_timezone():
    dt = parse_exif_datetime("2026:08:06 10:30:00", TZ, "+00:00")  # 13:30 Bucharest
    assert classify_phase(dt, START, END) == "during"


def test_iso_with_z_from_video_metadata():
    dt = parse_exif_datetime("2026-08-10T08:00:00.000000Z", TZ)
    assert dt.tzinfo is not None and dt.astimezone(UTC).hour == 8
    assert classify_phase(dt, START, END) == "post"


def test_garbage_and_unset_clock_return_none():
    assert parse_exif_datetime("", TZ) is None
    assert parse_exif_datetime("not a date", TZ) is None
    assert parse_exif_datetime("1970:01:01 00:00:00", TZ) is None


def test_boundaries_are_during():
    assert classify_phase(START, START, END) == "during"
    assert classify_phase(END, START, END) == "during"

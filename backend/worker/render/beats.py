"""Beat + downbeat detection (librosa), run once per uploaded track."""

import logging
import tempfile
import uuid
from pathlib import Path

import numpy as np

from app import storage
from app.db import SessionLocal
from app.models import Track
from worker import ffmpeg_tools as ff

log = logging.getLogger(__name__)


def beat_strengths(y: np.ndarray, sr: int, onset_env: np.ndarray, beat_idx: np.ndarray) -> list[float]:
    """0..1 per beat: how hard it hits (onset peak near the beat) and how loud the music is there (RMS),
    so drops and big hits score high and quiet intros low. Drives transitions vs. effects (issue #21)."""
    import librosa

    n = len(onset_env)
    onset = np.array(
        [onset_env[max(0, i - 2) : min(n, i + 3)].max() for i in beat_idx]
    )  # peak may sit ±2 frames off
    rms = librosa.feature.rms(y=y)[0]
    rms = np.array([rms[min(len(rms) - 1, i)] for i in beat_idx])

    def norm(v: np.ndarray) -> np.ndarray:
        hi = np.percentile(v, 95) if len(v) else 1.0
        return np.clip(v / hi, 0.0, 1.0) if hi > 0 else np.zeros_like(v)

    return [round(float(s), 3) for s in 0.6 * norm(onset) + 0.4 * norm(rms)]


def analyze_beats(path: Path) -> dict:
    import librosa

    y, sr = librosa.load(str(path), sr=22050, mono=True)
    duration = float(len(y) / sr)
    onset_env = librosa.onset.onset_strength(y=y, sr=sr)
    tempo, beat_frames = librosa.beat.beat_track(onset_envelope=onset_env, sr=sr, units="frames")
    beats = librosa.frames_to_time(beat_frames, sr=sr)
    bpm = float(np.atleast_1d(tempo)[0])
    if len(beats) < 8:  # ambient / no clear beat: synthesize a grid
        bpm = bpm if bpm > 40 else 120.0
        beats = np.arange(0.0, duration, 60.0 / bpm)
        beat_frames = librosa.time_to_frames(beats, sr=sr)

    # downbeats ≈ every 4th beat; choose the phase whose beats carry the most onset energy
    idx = np.clip(beat_frames, 0, len(onset_env) - 1)
    strengths = onset_env[idx]
    phase = int(np.argmax([strengths[i::4].sum() for i in range(4)]))
    downbeats = beats[phase::4]
    return {
        "beat_strengths": beat_strengths(y, sr, onset_env, idx),
        "duration": round(duration, 3),
        "bpm": round(bpm, 2),
        "beats": [round(float(b), 3) for b in beats],
        "downbeats": [round(float(b), 3) for b in downbeats],
    }


def process_track(track_id: str) -> None:
    with SessionLocal() as db:
        t = db.get(Track, uuid.UUID(track_id))
        if not t:
            return
        t.status = "processing"
        db.commit()
        try:
            with tempfile.TemporaryDirectory(prefix="pv_track_") as td:
                src = storage.download(t.key, Path(td) / ("src" + Path(t.key).suffix))
                wav = Path(td) / "track.wav"  # decode via ffmpeg: robust for mp3/m4a on Windows
                ff.run(["ffmpeg", "-y", "-i", str(src), "-ac", "1", "-ar", "22050", str(wav)])
                res = analyze_beats(wav)
            t.duration, t.bpm, t.beats, t.downbeats = (
                res["duration"],
                res["bpm"],
                res["beats"],
                res["downbeats"],
            )
            t.beat_strengths = res["beat_strengths"]
            t.status = "ready"
            db.commit()
            log.info("track %s: %.1f bpm, %d beats", t.title, t.bpm, len(t.beats))
        except Exception:  # noqa: BLE001
            db.rollback()
            t = db.get(Track, uuid.UUID(track_id))
            t.status = "failed"
            db.commit()
            log.exception("track processing failed")

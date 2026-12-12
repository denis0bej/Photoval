"""Beat-grid timelines for the Story and Hype presets. Pure functions: every cut lands on a beat."""

from dataclasses import dataclass

from worker.render.select import Candidate

CHAPTER_TITLES = {"pre": "Before", "during": "The Festival", "post": "After"}


@dataclass
class Segment:
    kind: str  # title | photo | video
    t0: float  # seconds from video start
    t1: float
    item: Candidate | None = None
    text: str = ""
    sub: str = ""
    punch: bool = False  # zoom bump at the start (hype)
    flash: bool = False  # white flash at the start (downbeat)
    fade_in: bool = False
    fade_out: bool = False
    kb_seed: int = 0  # Ken Burns direction

    @property
    def duration(self) -> float:
        return self.t1 - self.t0


@dataclass
class Timeline:
    audio_start: float
    segments: list[Segment]

    @property
    def duration(self) -> float:
        return self.segments[-1].t1 if self.segments else 0.0


def pick_audio_start(
    beats: list[float], downbeats: list[float], track_len: float, target: float, at: float
) -> float:
    """First downbeat at/after `at` of the track that still leaves `target` seconds of music."""
    latest = max(0.0, track_len - target - 0.5)
    want = min(track_len * at, latest)
    for d in downbeats or beats:
        if want <= d <= latest:
            return d
    return (downbeats or beats or [0.0])[0]


class _Grid:
    def __init__(self, beats: list[float], audio_start: float, downbeats: list[float]):
        self.t = [round(b - audio_start, 4) for b in beats if b >= audio_start - 1e-3]
        self.down = {round(d - audio_start, 4) for d in downbeats if d >= audio_start - 1e-3}
        self.i = 0

    def can(self, k: int) -> bool:
        return self.i + k < len(self.t)

    def take(self, k: int) -> tuple[float, float, bool]:
        t0, t1 = self.t[self.i], self.t[self.i + k]
        self.i += k
        return t0, t1, t0 in self.down

    @property
    def beat_len(self) -> float:
        if len(self.t) < 2:
            return 0.5
        return (self.t[-1] - self.t[0]) / (len(self.t) - 1)


def _clip_beats(item: Candidate, beat_len: float, lo: int, hi: int) -> int:
    seg = item.best_segment or {"start": 0, "end": 3}
    return max(lo, min(hi, round((seg["end"] - seg["start"]) / beat_len)))


def build_story(
    chapters: dict[str, list[Candidate]],
    beats: list[float],
    downbeats: list[float],
    track_len: float,
    title: str,
    subtitle: str = "",
    target: float = 50.0,
) -> Timeline:
    audio_start = pick_audio_start(beats, downbeats, track_len, target, at=0.08)
    g = _Grid(beats, audio_start, downbeats)
    if len(g.t) < 4:
        return Timeline(audio_start, [])
    bl = g.beat_len
    target_beats = int(target / bl)
    phases = [p for p in ("pre", "during", "post") if chapters.get(p)]
    n_items = sum(len(chapters[p]) for p in phases)
    title_beats = 4 + 4 + 4 * len(phases)  # intro + outro + chapter cards
    per_item = max(2, min(4, round((target_beats - title_beats) / max(1, n_items))))

    segs: list[Segment] = []

    def add(kind: str, k: int, **kw) -> bool:
        if not g.can(k):
            return False
        t0, t1, on_down = g.take(k)
        segs.append(Segment(kind, t0, t1, kb_seed=len(segs), **kw))
        return True

    add("title", 4, text=title, sub=subtitle, fade_in=True)
    for p in phases:
        if not add("title", 4, text=CHAPTER_TITLES[p], sub="", fade_in=True):
            break
        for item in chapters[p]:
            k = _clip_beats(item, bl, 2, 8) if item.kind == "video" else per_item
            if not g.can(k + 4):  # always keep room for the outro
                break
            add(item.kind, k, item=item)
        if segs:
            segs[-1].fade_out = True
    add("title", 4, text="Photoval", sub=title, fade_in=True, fade_out=True)
    return Timeline(audio_start, segs)


def build_hype(
    items: list[Candidate],
    beats: list[float],
    downbeats: list[float],
    track_len: float,
    title: str,
    target: float = 18.0,
) -> Timeline:
    audio_start = pick_audio_start(beats, downbeats, track_len, target, at=0.30)  # into the track = energy
    g = _Grid(beats, audio_start, downbeats)
    if len(g.t) < 4:
        return Timeline(audio_start, [])
    per_cut = 1 if len(items) >= 24 else 2
    max_beats = int(target / g.beat_len)
    segs: list[Segment] = []
    used = 0
    for item in items:
        k = min(_clip_beats(item, g.beat_len, 2, 4), 4) if item.kind == "video" else per_cut
        if used + k > max_beats - 2 or not g.can(k + 2):
            break
        t0, t1, on_down = g.take(k)
        used += k
        segs.append(Segment(item.kind, t0, t1, item=item, punch=True, flash=on_down, kb_seed=len(segs)))
    if g.can(2):
        t0, t1, _ = g.take(2)
        segs.append(Segment("title", t0, t1, text="Photoval", sub=title, flash=True, fade_out=True))
    return Timeline(audio_start, segs)

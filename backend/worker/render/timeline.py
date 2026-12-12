"""Beat-grid timelines for the Story and Hype presets. Pure functions: every cut lands on a beat.

Beat hierarchy (issue #21): cuts happen on *strong* beats (downbeats / beat 3 of the bar) and carry a
transition centered on that beat; the *weak* beats inside a photo get short effects whose intensity follows
the beat's strength. The biggest energy jump in the used part of the track is the "drop" and gets the
strongest transition.

Pacing follows the music (video review item 01): Hype holds 4 beats in quiet bars, 2 in normal ones and
cuts on every beat for the 2 bars after the drop; Story gives its 4-beat holds to the best photos but only
in quieter bars. Flash / glitch / RGB split are reserved for the loudest beats (top 10%).
"""

from dataclasses import dataclass, field

import numpy as np

from worker.render.select import Candidate

CHAPTER_TITLES = {"pre": "Before", "during": "The Festival", "post": "After"}

STORY_TRANSITIONS = ["whip", "zoom_through"]  # loud downbeats; other story cuts crossfade
STORY_EFFECTS = ["zoom_pulse", "exposure"]
HYPE_ACCENT_TRANSITIONS = ["flash", "glitch"]  # downbeat cuts on the loudest beats (top 10%)
HYPE_TRANSITIONS = ["whip", "zoom_through"]  # other downbeat cuts
HYPE_ACCENT_EFFECTS = ["rgb_split"]  # the loudest inner beats
HYPE_EFFECTS = ["shake", "exposure", "zoom_pulse", "vignette"]
DROP_ZONE_BEATS = 8  # hype cuts on every beat for 2 bars after the drop


@dataclass
class Segment:
    kind: str  # title | photo | video
    t0: float  # seconds from video start
    t1: float
    item: Candidate | None = None
    text: str = ""
    sub: str = ""
    punch: bool = False  # zoom bump at the start (hard cut on a strong beat)
    flash: bool = False  # white flash at the start
    fade_in: bool = False
    fade_out: bool = False
    kb_seed: int = 0  # Ken Burns variation (direction alternates per segment)
    transition_in: str | None = None  # fx.TRANSITIONS key, centered on t0 (blends from the previous segment)
    transition_strength: float = 0.0
    is_drop: bool = False  # this cut is the track's drop (gets the full-strength zoom-through)
    # beat effects inside the segment: (t from segment start, fx.EFFECTS key, strength)
    effects: list[tuple[float, str, float]] = field(default_factory=list)
    # title cards (titles.py): animation style, beat times inside the card, and the freeze-frame background
    style: str = ""
    beat_times: list[float] = field(default_factory=list)
    bg_item: Candidate | None = None  # photo shown (frozen, dimmed) behind the card
    bg_seed: int = 0  # Ken Burns seed of that photo's own segment, so the freeze matches it exactly
    bg_p: float = 0.0  # 0 = the photo's first frame (it follows the card), 1 = its last (it precedes it)

    @property
    def duration(self) -> float:
        return self.t1 - self.t0


@dataclass
class Timeline:
    audio_start: float
    segments: list[Segment]
    sweeps: list[float] = field(default_factory=list)  # light-sweep start times (decor.py), on downbeats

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


def fallback_strengths(beats: list[float], downbeats: list[float]) -> list[float]:
    """For tracks analyzed before beat strengths existed: downbeat 1.0, beat 3 of the bar 0.7, others 0.45."""
    down = {round(d, 3) for d in downbeats}
    out, since = [], 99
    for b in beats:
        since = 0 if round(b, 3) in down else since + 1
        out.append(1.0 if since == 0 else 0.7 if since == 2 else 0.45)
    return out


class _Grid:
    """Beats relative to audio_start, with strength and downbeat flags, consumed left to right."""

    def __init__(
        self, beats: list[float], audio_start: float, downbeats: list[float], strengths: list[float] | None
    ):
        strengths = (
            strengths if strengths and len(strengths) == len(beats) else fallback_strengths(beats, downbeats)
        )
        keep = [i for i, b in enumerate(beats) if b >= audio_start - 1e-3]
        self.t = [round(beats[i] - audio_start, 4) for i in keep]
        self.s = [float(strengths[i]) for i in keep]
        down = {round(d - audio_start, 4) for d in downbeats if d >= audio_start - 1e-3}
        self.down = [t in down for t in self.t]
        self.i = 0

    def can(self, k: int) -> bool:
        return self.i + k < len(self.t)

    def take(self, k: int) -> tuple[int, int]:
        """Consume k beats; returns (start beat index, end beat index)."""
        i0 = self.i
        self.i += k
        return i0, self.i

    @property
    def beat_len(self) -> float:
        if len(self.t) < 2:
            return 0.5
        return (self.t[-1] - self.t[0]) / (len(self.t) - 1)

    def drop_index(self, upto: int, window: int = 8) -> int | None:
        """Beat with the biggest jump in mean strength (next `window` beats vs previous), if large enough."""
        s = np.array(self.s[: max(upto, 0)])
        if len(s) < 2 * window + 1:
            return None
        jumps = [s[i : i + window].mean() - s[i - window : i].mean() for i in range(window, len(s) - window)]
        i = int(np.argmax(jumps))
        return i + window if jumps[i] > 0.2 else None

    def bar_energy(self, i: int) -> float:
        """Mean strength of the 4 beats starting at i (what a 4-beat hold from here would cover)."""
        window = self.s[i : i + 4]
        return float(np.mean(window)) if window else 0.0

    def quantile(self, q: float, upto: int) -> float:
        """Quantile of single-beat strengths (for accents)."""
        window = self.s[: max(1, upto)]
        return float(np.quantile(window, q)) if window else 1.0

    def bar_quantile(self, q: float, upto: int) -> float:
        """Quantile of bar energies (4-beat means, on beat 1 and 3), to compare with bar_energy()."""
        bars = [self.bar_energy(i) for i in range(0, max(2, upto - 3), 2)]
        return float(np.quantile(bars, q)) if bars else 1.0

    def inner_effects(
        self,
        i0: int,
        i1: int,
        kinds: list[str],
        min_strength: float,
        scale: float,
        rot: int,
        floor: float = 0.0,
    ):
        """Effects on the beats strictly inside [i0, i1): (t from segment start, kind, strength).
        Only beats with strength >= min_strength; effect strength = max(floor, beat strength * scale)."""
        out = []
        for j in range(i0 + 1, i1):
            if self.s[j] >= min_strength:
                strength = round(max(floor, self.s[j] * scale), 3)
                out.append((self.t[j] - self.t[i0], kinds[(rot + j) % len(kinds)], strength))
        return out


def _clip_beats(item: Candidate, beat_len: float, lo: int, hi: int) -> int:
    """Beats for a clip: its best segment length, rounded to an even count (cuts stay on strong beats)."""
    seg = item.best_segment or {"start": 0, "end": 3}
    k = max(lo, min(hi, round((seg["end"] - seg["start"]) / beat_len)))
    return k + (k % 2)


def titles_style(phase: str) -> str:
    from worker.render.titles import CHAPTER_STYLES

    return CHAPTER_STYLES.get(phase, "slab")


def finish_titles(segs: list[Segment]) -> None:
    """Wire title cards into their neighbours:
    - background = the photo that follows the card, frozen at its first frame (for the outro: the photo before
      it, at its last frame), so the card hands over to / takes over from that photo without a cut;
    - the photo right after a card starts with no transition (it *is* the card's background coming alive);
    - the cut *into* a card gets the style's own transition (whip into the ticket, glitch into neon, ...)."""
    from worker.render.titles import STYLE_TRANSITION_IN

    def photo_after(i: int) -> int | None:
        j = i + 1
        while j < len(segs) and segs[j].kind == "title":
            j += 1
        return j if j < len(segs) and segs[j].kind == "photo" else None

    for i, seg in enumerate(segs):
        if seg.kind != "title":
            continue
        is_outro = i == len(segs) - 1 and i > 0
        if is_outro:
            j = i - 1 if segs[i - 1].kind == "photo" else None
        else:
            j = photo_after(i)
        if j is not None:
            seg.bg_item, seg.bg_seed, seg.bg_p = segs[j].item, segs[j].kb_seed, 1.0 if is_outro else 0.0
            if not is_outro and j == i + 1:
                segs[j].transition_in, segs[j].transition_strength = None, 0.0
        prev = segs[i - 1] if i > 0 else None
        if prev is None or (is_outro and j == i - 1):
            continue  # video start, or the outro takes over the last photo itself: no cut
        if prev.kind == "title" and prev.bg_item is seg.bg_item:
            continue  # two cards on the same frozen photo: the new card just animates in
        seg.transition_in, seg.transition_strength = STYLE_TRANSITION_IN.get(seg.style), 0.8


def _choose_holds(
    order: list[Candidate | None], g: "_Grid", bl: float, budget: int, quiet: float, calm: float
) -> set:
    """Which photos get a 4-beat hold (Story "middle option"). Dynamic programme over the playback order:
    a photo's start beat is its base position + 2 x (holds before it). Each hold is worth 1 + its score,
    minus 0.5 if its bar is louder than the median (`quiet`); never in the loudest quarter (> `calm`).
    So: as many holds as the budget allows (video length), on the best photos, preferably in quiet bars."""
    base, i = [], 0
    for e in order:
        base.append(i)
        i += 4 if e is None else _clip_beats(e, bl, 2, 8) if e.kind == "video" else 2
    neg = float("-inf")
    best = [0.0] + [neg] * budget  # best[h] = value with h holds so far
    choice: list[list[bool]] = []  # choice[j][h] = element j held, given h holds after it
    for j, e in enumerate(order):
        new, held = best[:], [False] * (budget + 1)
        if e is not None and e.kind != "video":
            for h in range(1, budget + 1):
                if best[h - 1] == neg:
                    continue
                energy = g.bar_energy(base[j] + 2 * (h - 1))
                if energy > calm:
                    continue
                v = best[h - 1] + 1 + e.adjusted - (0.5 if energy > quiet else 0.0)
                if v > new[h]:
                    new[h], held[h] = v, True
        best = new
        choice.append(held)
    h = max(range(budget + 1), key=lambda k: best[k])
    holds: set = set()
    for j in range(len(order) - 1, -1, -1):  # walk back through the choices
        if h > 0 and choice[j][h]:
            holds.add(order[j].id)
            h -= 1
    return holds


def _sweeps(g: "_Grid", segs: list[Segment], every: int, first: int) -> list[float]:
    """Light sweeps every `every` beats on downbeats, only over photos/clips (cards have their own look)."""
    if not segs:
        return []
    end = segs[-1].t1
    out = []
    for i in range(first, len(g.t), every):
        t = g.t[i]
        if t >= end - 1.0:
            break
        seg = next((s for s in segs if s.t0 - 1e-3 <= t < s.t1), None)
        if seg is not None and seg.kind != "title":
            out.append(t)
    return out


def _ensure_drop(segs: list[Segment], g: "_Grid", drop: int | None) -> None:
    """The drop must hit a real cut. If it fell on a title card (or the photo a card hands over to, which has
    no cut), give the full-strength zoom-through to the first cut at or after the drop."""
    if drop is None or any(s.is_drop and s.transition_in for s in segs):
        return
    for s in segs:  # a card or hand-over may have cleared the drop's transition: forget the stale flag
        s.is_drop = False
    t_drop = g.t[drop] - 1e-3
    for s in segs:
        if s.kind != "title" and s.t0 >= t_drop and s.transition_in is not None:
            s.transition_in, s.transition_strength, s.punch, s.is_drop = "zoom_through", 1.0, False, True
            return


def build_story(
    chapters: dict[str, list[Candidate]],
    beats: list[float],
    downbeats: list[float],
    track_len: float,
    title: str,
    subtitle: str = "",
    target: float = 50.0,
    strengths: list[float] | None = None,
) -> Timeline:
    audio_start = pick_audio_start(beats, downbeats, track_len, target, at=0.08)
    g = _Grid(beats, audio_start, downbeats, strengths)
    if len(g.t) < 4:
        return Timeline(audio_start, [])
    bl = g.beat_len
    target_beats = int(target / bl)
    phases = [p for p in ("pre", "during", "post") if chapters.get(p)]
    n_items = sum(len(chapters[p]) for p in phases)
    title_beats = 4 + 4 + 4 * len(phases)  # intro + outro + chapter cards
    # each photo gets 2 or 4 beats so cuts always fall on beat 1 or 3 of the bar; mix them to hit the target
    # length, and give the 4-beat holds to the best-scoring photos (hero shots linger)
    upto = min(len(g.t) - 1, target_beats)
    quiet = g.bar_quantile(0.5, upto)  # bar energy at or below the median = a quieter bar
    loud = g.quantile(0.75, upto)
    drop = g.drop_index(upto)
    # "middle option": 4-beat holds go to the best photos, but only where they land in a quieter bar.
    # Walk the photos best-first; a hold is kept only if that photo's bar is quiet. The budget (`spare`)
    # keeps the length near the target; everything else gets 2 beats (cuts stay on beat 1 or 3).
    order: list[Candidate | None] = [None]  # None = a 4-beat title card
    for p in phases:
        order += [None, *chapters[p]]
    spare = max(0, (target_beats - title_beats - 2 * n_items) // 2)

    holds = _choose_holds(order, g, bl, spare, quiet, g.bar_quantile(0.75, upto))

    segs: list[Segment] = []

    def add(kind: str, k: int, **kw) -> bool:
        if not g.can(k):
            return False
        i0, i1 = g.take(k)
        seg = Segment(kind, g.t[i0], g.t[i1], kb_seed=len(segs), **kw)
        if kind == "title":
            seg.beat_times = [round(g.t[j] - g.t[i0], 4) for j in range(i0, i1)]
        if kind != "title" and segs and segs[-1].kind != "title":
            strength = g.s[i0]
            if drop is not None and i0 <= drop < i1:
                seg.transition_in, seg.transition_strength, seg.is_drop = "zoom_through", 1.0, True
            elif g.down[i0] and strength >= loud:
                seg.transition_in = STORY_TRANSITIONS[len(segs) % len(STORY_TRANSITIONS)]
                seg.transition_strength = strength
            else:
                seg.transition_in, seg.transition_strength = "crossfade", strength
        if kind == "photo":
            seg.effects = g.inner_effects(i0, i1, STORY_EFFECTS, min_strength=0.55, scale=0.6, rot=len(segs))
        segs.append(seg)
        return True

    add("title", 4, text=title, sub=subtitle, fade_in=True, style="slab")
    for p in phases:
        if not add("title", 4, text=CHAPTER_TITLES[p], sub=title, style=titles_style(p)):
            break
        for item in chapters[p]:
            k = _clip_beats(item, bl, 2, 8) if item.kind == "video" else 4 if item.id in holds else 2
            if not g.can(k + 4):  # always keep room for the outro
                break
            add(item.kind, k, item=item)
    add("title", 4, text="Photoval", sub=title, style="burst")
    finish_titles(segs)
    _ensure_drop(segs, g, drop)
    return Timeline(audio_start, segs, _sweeps(g, segs, every=16, first=8))


def build_hype(
    items: list[Candidate],
    beats: list[float],
    downbeats: list[float],
    track_len: float,
    title: str,
    target: float = 18.0,
    strengths: list[float] | None = None,
) -> Timeline:
    audio_start = pick_audio_start(beats, downbeats, track_len, target, at=0.30)  # into the track = energy
    g = _Grid(beats, audio_start, downbeats, strengths)
    if len(g.t) < 4:
        return Timeline(audio_start, [])
    max_beats = int(target / g.beat_len)
    upto = min(len(g.t) - 1, max_beats + 8)
    drop = g.drop_index(min(len(g.t) - 1, max_beats))
    quiet = g.bar_quantile(0.35, upto)  # bar energy strictly below this = a quiet bar (flat energy: none)
    top = g.quantile(0.90, upto)  # the loudest 10% of beats get the accents
    segs: list[Segment] = []
    used = 0
    for item in items:
        i = g.i
        in_drop_zone = drop is not None and drop <= i < drop + DROP_ZONE_BEATS
        if item.kind == "video":
            k = min(_clip_beats(item, g.beat_len, 2, 4), 4)
        elif in_drop_zone or i % 2:  # every beat after the drop; after it, one beat to get back on 1 / 3
            k = 1
        elif drop is not None and i < drop < i + 2:
            k = drop - i  # land the cut exactly on the drop
        elif i % 4 == 0 and g.bar_energy(i) < quiet and used + 4 <= max_beats - 2:
            k = 4  # quiet bar: hold the whole bar
        else:
            k = 2
        if used + k > max_beats - 2 or not g.can(k + 2):
            break
        i0, i1 = g.take(k)
        used += k
        seg = Segment(item.kind, g.t[i0], g.t[i1], item=item, kb_seed=len(segs))
        if segs:
            if drop is not None and i0 <= drop < i1:
                seg.transition_in, seg.transition_strength, seg.is_drop = "zoom_through", 1.0, True
            elif g.down[i0] and g.s[i0] >= top:
                seg.transition_in = HYPE_ACCENT_TRANSITIONS[len(segs) % len(HYPE_ACCENT_TRANSITIONS)]
                seg.transition_strength = max(0.6, g.s[i0])
            elif g.down[i0] and not in_drop_zone:
                seg.transition_in = HYPE_TRANSITIONS[len(segs) % len(HYPE_TRANSITIONS)]
                seg.transition_strength = max(0.6, g.s[i0])
            else:
                seg.punch = True  # hard cut + zoom bump (beat-3 cuts and the fast cuts after the drop)
        else:
            seg.punch = True
        seg.effects = [
            (t, HYPE_ACCENT_EFFECTS[0] if g.s[i0 + round(t / g.beat_len)] >= top else kind, st)
            for t, kind, st in g.inner_effects(i0, i1, HYPE_EFFECTS, 0.0, 1.0, rot=len(segs), floor=0.35)
        ]
        segs.append(seg)
    if g.can(2):
        i0, i1 = g.take(2)
        segs.append(
            Segment(
                "title",
                g.t[i0],
                g.t[i1],
                text="Photoval",
                sub=title,
                style="burst",
                beat_times=[round(g.t[j] - g.t[i0], 4) for j in range(i0, i1)],
            )
        )
    finish_titles(segs)
    _ensure_drop(segs, g, drop)
    return Timeline(audio_start, segs, _sweeps(g, segs, every=8, first=4))

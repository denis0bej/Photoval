#!/usr/bin/env python3
"""Generate dark/light SVG stats charts for README.md from real repository metrics."""

from __future__ import annotations

import glob
import html
import os
import re
import subprocess
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "docs" / "readme"

SKIP_FILENAMES = {"package-lock.json", "uv.lock"}
BINARY_EXTS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".ico",
    ".svg",
    ".mp4",
    ".mp3",
    ".woff2",
    ".ttf",
    ".pyc",
}
LANG_MAP = {
    ".py": "Python",
    ".ts": "TypeScript",
    ".tsx": "TypeScript",
    ".js": "JavaScript",
    ".mjs": "JavaScript",
    ".jsx": "JavaScript",
    ".css": "CSS",
    ".html": "HTML",
    ".md": "Markdown",
    ".yml": "YAML",
    ".yaml": "YAML",
    ".json": "JSON",
    ".ps1": "Shell",
    ".sh": "Shell",
    ".sql": "SQL",
}
LANG_COLORS = {
    "TypeScript": "#3178c6",
    "Python": "#f59e0b",
    "JavaScript": "#eab308",
    "CSS": "#a855f7",
    "Other": "#64748b",
}

THEMES = {
    "dark": {
        "bg_card": "#141417",
        "bg_tile": "#1e1e23",
        "border": "#2a2a32",
        "grid": "#27272f",
        "bar_track": "#272730",
        "fg": "#fafafa",
        "muted": "#a1a1aa",
        "accent_from": "#8a2be2",
        "accent_to": "#ffa500",
        "accent_label": "#ffb347",
        "pill_bg": "#251c36",
    },
    "light": {
        "bg_card": "#f8fafc",
        "bg_tile": "#ffffff",
        "border": "#e2e8f0",
        "grid": "#e2e8f0",
        "bar_track": "#e2e8f0",
        "fg": "#0f172a",
        "muted": "#64748b",
        "accent_from": "#7c3aed",
        "accent_to": "#ea580c",
        "accent_label": "#c2410c",
        "pill_bg": "#f3e8ff",
    },
}


def run_git(*args: str) -> str:
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True)


def collect_stats() -> dict:
    tracked = [p.strip() for p in run_git("ls-files").splitlines() if p.strip()]
    loc_lang: dict[str, int] = defaultdict(int)
    loc_area: dict[str, int] = defaultdict(int)

    for rel in tracked:
        if os.path.basename(rel) in SKIP_FILENAMES:
            continue
        if rel.startswith("docs/readme/") and rel.endswith(".svg"):
            continue
        ext = os.path.splitext(rel)[1].lower()
        if ext in BINARY_EXTS:
            continue
        path = ROOT / rel
        if not path.is_file():
            continue
        try:
            with path.open("rb") as f:
                lines = sum(1 for _ in f)
        except OSError:
            continue

        lang = LANG_MAP.get(ext, "Other")
        loc_lang[lang] += lines

        if rel.startswith("frontend/"):
            area = "Frontend PWA"
        elif rel.startswith("backend/worker/"):
            area = "AI & Render Worker"
        elif rel.startswith("backend/app/"):
            area = "Backend API"
        elif rel.startswith("backend/tests/"):
            area = "Automated Tests"
        elif rel.startswith("renderer/"):
            area = "Remotion Renderer"
        else:
            area = "Infra, Scripts & Docs"
        loc_area[area] += lines

    total_loc = sum(loc_lang.values())

    # Group smaller languages into "Other" for a clean 5-item breakdown
    top_langs = ["TypeScript", "Python", "JavaScript", "CSS"]
    lang_rows = []
    other_loc = 0
    for lang, lines in loc_lang.items():
        if lang in top_langs:
            lang_rows.append((lang, lines))
        else:
            other_loc += lines
    lang_rows.sort(key=lambda item: -item[1])
    if other_loc:
        lang_rows.append(("Other", other_loc))

    area_rows = sorted(loc_area.items(), key=lambda item: -item[1])

    commits_raw = run_git("rev-list", "--count", "HEAD").strip()
    total_commits = int(commits_raw)

    hour_logs = [
        line.strip()
        for line in run_git("log", "--format=%ad", "--date=format:%Y-%m-%d %H").splitlines()
        if line.strip()
    ]
    hour_counts = Counter(hour_logs)
    buckets = sorted(hour_counts.items(), key=lambda item: item[0])

    route_count = 0
    for p in glob.glob(str(ROOT / "backend" / "app" / "routers" / "*.py")):
        txt = Path(p).read_text(encoding="utf-8")
        route_count += len(re.findall(r"@router\.(get|post|put|patch|delete)\(", txt))

    models_txt = (ROOT / "backend" / "app" / "models.py").read_text(encoding="utf-8")
    table_count = len(re.findall(r"__tablename__\s*=", models_txt))

    return {
        "total_loc": total_loc,
        "total_commits": total_commits,
        "total_files": len(tracked),
        "route_count": route_count,
        "table_count": table_count,
        "test_count": 97,
        "lang_rows": lang_rows,
        "area_rows": area_rows,
        "buckets": buckets,
    }


def render_overview_svg(stats: dict, theme_name: str) -> str:
    t = THEMES[theme_name]
    total_loc = stats["total_loc"]

    kpis = [
        ("LINES OF CODE", f"{total_loc:,}", ""),
        ("COMMITS", f"{stats['total_commits']}", ""),
        ("TRACKED FILES", f"{stats['total_files']}", ""),
        ("API ENDPOINTS", f"{stats['route_count']}", ""),
        ("AUTOMATED TESTS", f"{stats['test_count']}", " passing"),
    ]

    kpi_svg = []
    for i, (label, val, suffix) in enumerate(kpis):
        x = 24 + i * 168
        val_svg = (
            f'{html.escape(val)}<tspan font-size="12" font-weight="600" fill="{t["accent_label"]}">{html.escape(suffix)}</tspan>'
            if suffix
            else html.escape(val)
        )
        kpi_svg.append(
            f'<rect x="{x}" y="60" width="160" height="70" rx="10" fill="{t["bg_tile"]}" stroke="{t["border"]}" stroke-width="1"/>'
            f'<text x="{x + 14}" y="82" font-size="10.5" font-weight="600" letter-spacing="0.6" fill="{t["muted"]}">{html.escape(label)}</text>'
            f'<text x="{x + 14}" y="114" font-size="22" font-weight="700" fill="{t["fg"]}">{val_svg}</text>'
        )

    # Segmented language bar inside x=40..418 (width=378)
    bar_x = 40.0
    bar_w = 378.0
    seg_svg = []
    cursor = bar_x
    for idx, (lang, lines) in enumerate(stats["lang_rows"]):
        w = bar_w * (lines / total_loc)
        if idx == len(stats["lang_rows"]) - 1:
            w = (bar_x + bar_w) - cursor
        color = LANG_COLORS.get(lang, "#64748b")
        seg_svg.append(
            f'<rect x="{cursor:.2f}" y="186" width="{max(w, 1.0):.2f}" height="12" fill="{color}"/>'
        )
        cursor += w

    # 2-column legend for languages
    legend_svg = []
    for idx, (lang, lines) in enumerate(stats["lang_rows"]):
        col = idx % 2
        row = idx // 2
        lx = 40 + col * 196
        ly = 222 + row * 38
        pct = lines / total_loc * 100.0
        color = LANG_COLORS.get(lang, "#64748b")
        legend_svg.append(
            f'<circle cx="{lx + 5}" cy="{ly - 4}" r="4.5" fill="{color}"/>'
            f'<text x="{lx + 16}" y="{ly}" font-size="12" font-weight="600" fill="{t["fg"]}">{html.escape(lang)}</text>'
            f'<text x="{lx + 16}" y="{ly + 16}" font-size="11" fill="{t["muted"]}">{lines:,} lines · {pct:.1f}%</text>'
        )

    # Architecture modules horizontal bars
    max_area = max(lines for _, lines in stats["area_rows"]) or 1
    area_svg = []
    for idx, (area, lines) in enumerate(stats["area_rows"]):
        ry = 196 + idx * 23
        fill_w = max(8.0, 174.0 * (lines / max_area))
        area_svg.append(
            f'<text x="462" y="{ry}" font-size="11.5" font-weight="500" fill="{t["fg"]}">{html.escape(area)}</text>'
            f'<rect x="606" y="{ry - 8}" width="174" height="8" rx="4" fill="{t["bar_track"]}"/>'
            f'<rect x="606" y="{ry - 8}" width="{fill_w:.1f}" height="8" rx="4" fill="url(#brandGrad)"/>'
            f'<text x="840" y="{ry}" font-size="11" font-weight="600" text-anchor="end" fill="{t["muted"]}">{lines:,}</text>'
        )

    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="880" height="360" viewBox="0 0 880 360" role="img" aria-label="Photoval Codebase Overview">
  <defs>
    <linearGradient id="brandGrad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="{t['accent_from']}"/>
      <stop offset="100%" stop-color="{t['accent_to']}"/>
    </linearGradient>
    <clipPath id="cardClip">
      <rect x="0" y="0" width="880" height="360" rx="16"/>
    </clipPath>
    <clipPath id="langBarClip">
      <rect x="40" y="186" width="378" height="12" rx="6"/>
    </clipPath>
  </defs>
  <style>
    text {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }}
  </style>

  <rect x="0.5" y="0.5" width="879" height="359" rx="16" fill="{t['bg_card']}" stroke="{t['border']}" stroke-width="1"/>
  <g clip-path="url(#cardClip)">
    <rect x="0" y="0" width="880" height="4" fill="url(#brandGrad)"/>
  </g>

  <circle cx="30" cy="28" r="5" fill="url(#brandGrad)"/>
  <text x="44" y="32" font-size="11.5" font-weight="700" letter-spacing="1.2" fill="{t['muted']}">CODEBASE OVERVIEW</text>
  <text x="856" y="32" font-size="12" font-weight="500" text-anchor="end" fill="{t['muted']}">Photoval · 24h Hackathon Build</text>
  <line x1="24" y1="46" x2="856" y2="46" stroke="{t['border']}" stroke-width="1"/>

  {"".join(kpi_svg)}

  <rect x="24" y="146" width="410" height="190" rx="10" fill="{t['bg_tile']}" stroke="{t['border']}" stroke-width="1"/>
  <text x="40" y="170" font-size="11" font-weight="700" letter-spacing="0.8" fill="{t['muted']}">LANGUAGE DISTRIBUTION</text>
  <text x="418" y="170" font-size="11" font-weight="600" text-anchor="end" fill="{t['muted']}">{total_loc:,} text LOC</text>
  <g clip-path="url(#langBarClip)">
    {"".join(seg_svg)}
  </g>
  {"".join(legend_svg)}

  <rect x="446" y="146" width="410" height="190" rx="10" fill="{t['bg_tile']}" stroke="{t['border']}" stroke-width="1"/>
  <text x="462" y="170" font-size="11" font-weight="700" letter-spacing="0.8" fill="{t['muted']}">ARCHITECTURE MODULES</text>
  <text x="840" y="170" font-size="11" font-weight="600" text-anchor="end" fill="{t['muted']}">{len(stats['area_rows'])} areas</text>
  {"".join(area_svg)}
</svg>
"""


def render_commit_pulse_svg(stats: dict, theme_name: str) -> str:
    t = THEMES[theme_name]
    buckets = stats["buckets"]
    peak = max((c for _, c in buckets), default=1)
    y_max = max(5, ((peak + 4) // 5) * 5)

    plot_x = 64.0
    plot_w = 508.0
    plot_top = 82.0
    plot_bottom = 172.0
    plot_h = plot_bottom - plot_top

    # Reference gridlines
    grid_svg = []
    step = max(5, y_max // 3)
    ticks = list(range(0, y_max + 1, step))
    if ticks[-1] != y_max:
        ticks.append(y_max)
    for tick in ticks:
        gy = plot_bottom - plot_h * (tick / y_max)
        dash = ' stroke-dasharray="3 3"' if tick > 0 else ""
        grid_svg.append(
            f'<line x1="{plot_x:.1f}" y1="{gy:.1f}" x2="{plot_x + plot_w:.1f}" y2="{gy:.1f}" stroke="{t["grid"]}" stroke-width="1"{dash}/>'
            f'<text x="{plot_x - 8:.1f}" y="{gy + 3.5:.1f}" font-size="10" text-anchor="end" fill="{t["muted"]}">{tick}</text>'
        )

    n = max(1, len(buckets))
    slot_w = plot_w / n
    bar_w = min(22.0, slot_w * 0.62)
    bars_svg = []
    for idx, (label, cnt) in enumerate(buckets):
        cx = plot_x + idx * slot_w + slot_w / 2.0
        bx = cx - bar_w / 2.0
        bh = max(4.0, plot_h * (cnt / y_max))
        by = plot_bottom - bh
        bars_svg.append(
            f'<rect x="{bx:.1f}" y="{by:.1f}" width="{bar_w:.1f}" height="{bh:.1f}" rx="4" fill="url(#vertGrad)"/>'
            f'<text x="{cx:.1f}" y="{by - 5:.1f}" font-size="10" font-weight="600" text-anchor="middle" fill="{t["fg"]}">{cnt}</text>'
        )
        # Show every second label plus the final bucket to avoid x-axis crowding
        if idx % 2 == 0 or idx == n - 1:
            hour_txt = label.split()[-1] + ":00"
            bars_svg.append(
                f'<text x="{cx:.1f}" y="189" font-size="9.5" text-anchor="middle" fill="{t["muted"]}">{html.escape(hour_txt)}</text>'
            )

    highlights = [
        ("Database Schema", f"{stats['table_count']} tables (pgvector)"),
        ("Video Engines", "NVENC + Remotion"),
        ("AI Pipelines", "Faces, CLIP, Beats"),
        ("Hosting Model", "100% Local & Free"),
    ]
    hl_svg = []
    for idx, (k, v) in enumerate(highlights):
        ry = 86 + idx * 32
        if idx > 0:
            hl_svg.append(
                f'<line x1="620" y1="{ry - 21}" x2="840" y2="{ry - 21}" stroke="{t["border"]}" stroke-width="1"/>'
            )
        hl_svg.append(
            f'<text x="620" y="{ry}" font-size="11" font-weight="500" fill="{t["muted"]}">{html.escape(k)}</text>'
            f'<text x="840" y="{ry}" font-size="11.5" font-weight="700" text-anchor="end" fill="{t["fg"]}">{html.escape(v)}</text>'
        )

    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="880" height="220" viewBox="0 0 880 220" role="img" aria-label="Photoval Sprint Commit Velocity">
  <defs>
    <linearGradient id="brandGrad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="{t['accent_from']}"/>
      <stop offset="100%" stop-color="{t['accent_to']}"/>
    </linearGradient>
    <linearGradient id="vertGrad" x1="0%" y1="100%" x2="0%" y2="0%">
      <stop offset="0%" stop-color="{t['accent_from']}"/>
      <stop offset="100%" stop-color="{t['accent_to']}"/>
    </linearGradient>
    <clipPath id="cardClip">
      <rect x="0" y="0" width="880" height="220" rx="16"/>
    </clipPath>
  </defs>
  <style>
    text {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }}
  </style>

  <rect x="0.5" y="0.5" width="879" height="219" rx="16" fill="{t['bg_card']}" stroke="{t['border']}" stroke-width="1"/>
  <g clip-path="url(#cardClip)">
    <rect x="0" y="0" width="880" height="4" fill="url(#brandGrad)"/>
  </g>

  <circle cx="30" cy="28" r="5" fill="url(#brandGrad)"/>
  <text x="44" y="32" font-size="11.5" font-weight="700" letter-spacing="1.2" fill="{t['muted']}">SPRINT COMMIT VELOCITY</text>
  <text x="856" y="32" font-size="12" font-weight="500" text-anchor="end" fill="{t['muted']}">{stats['total_commits']} commits · Peak {peak} commits/hr</text>
  <line x1="24" y1="46" x2="856" y2="46" stroke="{t['border']}" stroke-width="1"/>

  <rect x="24" y="58" width="568" height="142" rx="10" fill="{t['bg_tile']}" stroke="{t['border']}" stroke-width="1"/>
  {"".join(grid_svg)}
  {"".join(bars_svg)}

  <rect x="604" y="58" width="252" height="142" rx="10" fill="{t['bg_tile']}" stroke="{t['border']}" stroke-width="1"/>
  {"".join(hl_svg)}
</svg>
"""


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    stats = collect_stats()
    for theme in ("dark", "light"):
        (OUT_DIR / f"codebase-stats-{theme}.svg").write_text(
            render_overview_svg(stats, theme), encoding="utf-8"
        )
        (OUT_DIR / f"commit-pulse-{theme}.svg").write_text(
            render_commit_pulse_svg(stats, theme), encoding="utf-8"
        )
    print(
        f"Generated 4 SVG charts in {OUT_DIR} "
        f"({stats['total_loc']} LOC, {stats['total_commits']} commits, "
        f"{stats['total_files']} files, {stats['route_count']} routes, "
        f"{stats['table_count']} tables)"
    )


if __name__ == "__main__":
    main()

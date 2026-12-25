# FreeDish TV — Design System

A calm, editorial live-television interface modeled after real broadcast apps (BBC iPlayer, Apple TV, YouTube TV) rather than generic dark SaaS dashboards.

## Principles
- **Video first**: The live stream sits immediately at the top of the viewport on desktop, tablet, and mobile. Channel metadata, routing, and queue controls live calmly below the video frame.
- **Calm live playback**: Live channels show a single quiet `Live` indicator dot—never a thick animated progress bar, filling buffer track, or ticking elapsed timer. Seek bars appear only on finite VOD recordings as a slim 3px hairline track.
- **Restraint over badge soup**: One neutral surface family, one crisp primary action color (ivory), and one semantic live accent (vermilion). No rainbow pills, glowing outlines, or buzzword subtitles.
- **Crisp, honest imagery**: Real network logos render only when decoded at `>= 16×16` pixels inside a soft light matte tile (`#f4f3ef`). Missing, broken, or 1×1 tracking pixels gracefully fall back to curated-color typographic monograms.
- **Instant & lightweight**: Defer live search input updates, rank exact/prefix name matches first, and progressively batch large channel lists instead of mounting 1,500 cards at once.

## Palette
| Token | Value | Purpose |
| --- | --- | --- |
| `--bg-canvas` | `#0e0f11` | Warm obsidian studio ground |
| `--bg-surface` | `#16171a` | Primary panel & control surface |
| `--bg-surface-elevated` | `#1d1f23` | Active menus, inputs, raised dialogs |
| `--bg-surface-hover` | `#24272c` | Subtle hover wash on rows and buttons |
| `--bg-surface-inset` | `#111215` | Quiet recessed controls and empty wells |
| `--border-hairline` | `rgba(255, 255, 255, 0.08)` | Row dividers and structural seams |
| `--border-subtle` | `rgba(255, 255, 255, 0.13)` | Cards, dialogs, inputs |
| `--border-control` | `rgba(255, 255, 255, 0.22)` | Interactive control outlines |
| `--text-primary` | `#f2f0eb` | Warm ivory primary ink |
| `--text-secondary` | `#a3a098` | Warm stone metadata and descriptions |
| `--text-muted` | `#7d7b74` | Quiet hints and counts |
| `--accent-primary` | `#f2f0eb` | Primary CTA, active slider fill (`ink: #111214`) |
| `--accent-live` | `#e5484d` | Single live indicator dot & active stream dot |
| `--accent-freedish` | `#d99b26` | Subtle Free Dish attribution dot/text only |

## Typography
- **UI & Headings**: `Plus Jakarta Sans`, `'Segoe UI'`, system-ui, sans-serif (humanist, crisp, warm).
- **Timecodes & Error Codes Only**: `JetBrains Mono`, ui-monospace, monospace (tabular numerals).
- Drop decorative display fonts (`Space Grotesk`) and avoid uppercase monospace micro-labels.

## Components
- **Header**: Single-row sticky bar with compact mark, `FreeDish TV` (`India & World Live`), underline scope tabs (`All`, `Indian Free Dish`, `International`, `Favorites`, `Imported`), single accessible search input (`/` or `Ctrl+K`, `Enter` plays top match, `Escape` clears), `Import M3U` CTA, and shortcuts icon.
- **Video Player**:
  - Top: Clean 16:9 viewport with non-blocking `Unmute audio` button when autoplay is browser-muted, delayed buffering indicator (`400ms`), and clear error recovery overlay.
  - Controls bar: Minimal dark deck (`Play/Pause`, `Mute/Volume`, `Live` / `Go Live` indicator, slim VOD-only seek bar, `Quality`, `CC`, `Audio`, `Theater`, `PiP`, `Fullscreen`).
  - Now Playing bar (below player): Logo/monogram, channel name, `Country · Language · Category`, resolution readout, `Proxy`/`Direct` routing toggle, `Favorite`, `Previous` / `Next`.
- **Channel Guide**: Borderless panel with plain heading (`Channels`) + formatted count (`1,500`), compact Category/Country/Language selects, and flat rows separated by single hairlines (progressive batches of 80 with `IntersectionObserver` auto-load + `"Show more"` button).

## Copy Guidelines
- Use plain broadcast terms: `Channels`, `Loading…`, `Buffering…`, `Select a channel to watch`, `Live`, `Go Live`.
- Avoid synthetic dashboard jargon (`Signal Desk`, `Console`, `Tuning stream…`, `1501 CHS`).

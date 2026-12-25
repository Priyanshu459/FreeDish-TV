# FreeDish TV

A modern web application and standalone Windows desktop app (built with **React**, **TypeScript**, **Vite**, **Express**, **hls.js**, and **Tauri 2**) for watching publicly available **Indian Free Dish** and **international free-to-air (FTA), public-broadcast, and FAST** live TV channels.

> **Legal Notice:** FreeDish TV only indexes and plays publicly available free-to-air (FTA), public-broadcast, and official FAST live streams (and user-imported `.m3u` / `.m3u8` playlists). It does not include, scrape, or bypass DRM for paid subscription channels.

## Demo Video

[![FreeDish TV Demo](docs/demo-preview.jpg)](docs/demo.mp4)

**[Watch / Download the full demo video (`docs/demo.mp4`, 56s, 1918×1018, 8.2 MB)](docs/demo.mp4)** — shows live playback, theater/fullscreen controls, real-time search recommendations, favorites, and channel filtering in the standalone Windows desktop app.

## Features

- **1,500+ Live Channels** — Indian Free Dish (including DD National HD, DD News HD, DD India HD, and regional public channels) plus international FTA/public/FAST networks (such as France 24 English, etc.), plus custom M3U playlist import.
- **Adaptive 1080p Live Playback** — Powered by `hls.js` with automatic ABR quality switching, smooth buffering controls, audio-track selection, subtitles/CC toggle, theater mode, keyboard shortcuts, and a calm live indicator.
- **Real-Time Search & Recommendations** — Instant fuzzy search popover with typo tolerance, exact/related match tags, and one-click tuning.
- **Favorites & Pinning** — Star favorite channels from the catalog or search popover, filter by the Favorites tab, and pin favorites to the top.
- **Stream Health & Recovery Diagnostics** — Clear status badges and one-click recovery (`Retry Stream`, `Use Proxy`, `Copy Stream URL`, `Next Channel`) when a broadcaster's stream is offline or uses an unsupported codec.
- **Built-in SSRF-Hardened Proxy** — Local proxy server handles CORS and playlist rewriting safely for streams that cannot be loaded directly.
- **Standalone Windows Desktop App** — Packaged with Tauri 2 and an embedded Node.js sidecar so end users can run it directly on Windows without installing Node.js or starting a separate server.

## Download (Windows)

Download the latest release from the [Releases](https://github.com/Priyanshu459/FreeDish-TV/releases) page:

- **Installer:** `FreeDish TV_1.0.0_x64-setup.exe` (NSIS setup wizard)
- **Portable:** `FreeDish TV_1.0.0_x64-portable.exe` (run directly, no installation required)

## Development

### Prerequisites

- Node.js 20+
- npm
- Rust toolchain (only required for building the Tauri Windows desktop app)

### Install & Run (Web)

```bash
npm install
npm run dev
```

Build and start production web server:

```bash
npm run build
npm start
```

### Tests & Checks

```bash
npm run typecheck
npm run lint
npm run test:unit
npm run test:integration
npm run test:e2e
```

### Build Standalone Windows Desktop App

```bash
npm run build:desktop
```

Outputs are written to:

- `src-tauri/target/release/bundle/nsis/FreeDish TV_1.0.0_x64-setup.exe`
- `src-tauri/target/release/bundle/portable/FreeDish TV_1.0.0_x64-portable.exe`

## License

Licensed under the [MIT License](LICENSE).

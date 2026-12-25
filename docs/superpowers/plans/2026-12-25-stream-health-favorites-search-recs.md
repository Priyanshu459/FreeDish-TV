# Stream Reliability, Legal FTA Expansion, Favorites & Search Bar Recommendations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix "stream unavailable" failures with verified working Free-to-Air (FTA) streams, SSRF-safe stream health checks, smart Proxy/Direct & HEVC diagnostics, enhance favorite channel selection/pinning, and add an accessible live recommendation dropdown directly on the header search bar.

**Architecture:** Fix root causes across four independent layers while keeping the existing Tauri v2 + Node SEA sidecar (`127.0.0.1:0`) architecture intact. On the server, replace stale `fallbackCatalog.ts` URLs with live-verified public FTA URLs, deduplicate stale fallback URLs when live feeds provide newer streams for the same channel (`tvgId`/normalized name), and add a bounded SSRF-safe `POST /api/streams/check` health endpoint plus optional startup health pruning. On the client, add HEVC/codec-aware diagnostics and one-shot Proxy↔Direct recovery in `VideoPlayer.tsx`, elevate Favorites UX (pinned sorting, clearer saved styling, quick-save keyboard shortcut `S`, desktop WebView2 persistence check), and anchor a keyboard-navigable recommendation combobox dropdown as a sibling of `.search-field` in `HeaderBar.tsx` (preserving the single clear button invariant in `tests/e2e/searchClear.spec.ts`).

**Tech Stack:** TypeScript 5.8, React 19, Vite 6, Express 4, hls.js 1.6, Vitest 3, Playwright 1.51, Tauri v2 + Node SEA sidecar.

**Spec:** User request (2026-12-25) & diagnostic root-cause findings captured from live probes of `iptv-org/in.m3u` and `src/server/data/fallbackCatalog.ts`.

---

## Legal & Scope Boundary (Non-Negotiable)

- **Paid / non-free channels cannot be unlocked or streamed for free without authorization.** This plan explicitly forbids paywall bypass, DRM circumvention, credential sharing, scraping private tokens, or adding pirated/unauthorized mirrors for paid subscription channels (such as paid linear Sony/Star/Zee bouquets).
- Only **legal Free-to-Air (FTA)**, **official public broadcasters** (DD Free Dish / Prasar Bharati, Sansad TV, international public news), and **free ad-supported streaming TV (FAST)** streams may be added to `fallbackCatalog.ts` or curated sources.
- Community `iptv-org` entries that return HTTP 404 (e.g., `Sony Aath` at `http://27.124.71.27/Sony_Aath/index.m3u8`) or fail codec decoding in Chromium/WebView2 (`hvc1` HEVC without OS codec extension, e.g., `Sony Entertainment Television HD` at `http://38.96.178.205/SONYHD/index.m3u8`) will be accurately diagnosed and handled—never replaced with pirated streams.

## Verified Root Causes from Phase 1 Investigation

1. **Stale curated fallback URLs (`src/server/data/fallbackCatalog.ts`)**: `d3eyhgoylams0m.cloudfront.net/...` (DD National HD, DD Bharati, etc.) returned **HTTP 400 `application/json`**, and `d1y2h1y2k4f6b0.cloudfront.net/zeenews/master.m3u8` failed to connect. Live `iptv-org/in.m3u` already carries newer working URLs (`fta.ektv.in`, `cdn.pishow.tv`, `d3qs3d2rkhfqrt.cloudfront.net`, `d2lk5u59tns74c.cloudfront.net`, `dknttpxmr0dwf.cloudfront.net`).
2. **Duplicate fallback-over-live merging (`src/server/services/catalogService.ts`)**: `mergeChannels()` deduplicates strictly by URL, so stale fallback URLs remain in the catalog alongside working live URLs and sort ahead of them because `isFreeDishHighlight` adds `+1000` in `scoreChannelForCap`.
3. **Dead upstream streams (404 / unreachable)**: `Sony Aath` (`http://27.124.71.27/Sony_Aath/index.m3u8`) returned **HTTP 404 Not found** directly from upstream.
4. **HEVC (`hvc1`) decode mismatch**: `Sony Entertainment Television HD` (`http://38.96.178.205/SONYHD/index.m3u8`) returned HTTP 200 `#EXTM3U` with `CODECS="hvc1.1.4.L120.90,mp4a.40.2"`. Chromium/Edge WebView2 without Windows HEVC Video Extensions fails to decode `hvc1` in `hls.js` and surfaces a generic error.
5. **No automatic Proxy↔Direct fallback on recoverable network/CORS errors**: Users must manually click "Switch to Direct" / "Use Proxy" whenever a single CDN blocks the opposite transport.
6. **Search recommendations hidden at bottom of sidebar**: `getRecommendedChannelsForSearch()` only renders at the bottom of `ChannelGuide` (below up to 80 cards), not anchored to the top header search bar.

## Global Constraints

- Preserve Windows PowerShell 5.1 compatibility in all scripts/commands (`;` and `$LASTEXITCODE`, never `&&`/`||`).
- Preserve existing SSRF protections (`src/server/security/ssrf.ts`) on every server-side outbound request, including any new stream health endpoint.
- Preserve `tests/e2e/searchClear.spec.ts` invariant: `.search-field button` count MUST remain exactly `1` (mount the recommendation dropdown as a sibling of `.search-field` inside `.search-combobox-wrap`).
- Keep existing baseline green and expand tests via TDD (RED → verify failure → GREEN → refactor): baseline is 64 unit, 64 integration, 6 E2E tests.
- Follow `DESIGN.md` visual aesthetic (calm editorial dark theme, zero "AI slop" glow/clutter, crisp accessible contrast, keyboard-first UX).
- Rebuild and re-verify the standalone Windows desktop app (sidecar + NSIS installer + portable `.exe`) after web/server code changes pass all automated suites.

## Review Focus

1. **SSRF / DNS rebinding on `POST /api/streams/check`**: A malicious client sends `http://127.0.0.1/...`, `http://169.254.169.254/...`, or >20 URLs in a single batch → server MUST cap batch size (max 20), reject private/reserved IPs via `safeFetch`, and never hang beyond per-URL timeout (`4s`).
2. **Dead fallback vs. live `iptv-org` channel replacement**: When `fallbackCatalog` has a stale URL for `DDNational.in@HD` and live feed returns a working URL for `DDNational.in@HD` (same `tvgId` or normalized name+country), live URL wins and duplicate dead fallback is not surfaced as the flagship entry.
3. **HEVC (`hvc1`/`hev1`) stream on non-HEVC WebView2/Chromium**: When `hls.js` reports a codec/media error or manifest declares `hvc1`/`hev1` with `MediaSource.isTypeSupported` returning `false`, UI shows an actionable message ("HEVC/H.265 video codec is not supported by this browser/WebView2 without Windows HEVC Video Extensions") and offers Next Channel + Open External Player URL copy button instead of a vague generic failure.
4. **Search bar dropdown interaction with `/` shortcut, `Escape`, `ArrowUp`/`ArrowDown`, and `Clear search`**: Pressing `Escape` once closes/clears the dropdown query cleanly without fighting the global shortcut handler; clicking a recommendation tunes that channel and closes the dropdown; `.search-field button` count stays strictly `1`.
5. **Favorites persistence & edge cases**: Starring a channel from the search dropdown, channel card, or player bar stays synchronized across all three surfaces, pins favorites when enabled, and survives page reload / WebView2 restart without corrupting `localStorage` if a favorite channel ID disappears from the catalog.

---

### Task 1: Refresh Verified Legal FTA Fallback Catalog & Prefer Live Feed URLs

**Files:**
- Modify: `src/server/data/fallbackCatalog.ts`
- Modify: `src/server/services/catalogService.ts`
- Test: `tests/integration/catalog.test.ts`

**Interfaces:**
- Consumes: `parseM3U`, `Channel`, `normalizeHttpUrl`
- Produces:
  - Updated `CURATED_FREEDISH_M3U` and `CURATED_INTERNATIONAL_M3U` containing verified reachable official FTA/FAST URLs only (zero stale `d3eyhgoylams0m.cloudfront.net` dead URLs, zero unauthorized paid channels).
  - Updated `CatalogService` deduplication preference so live feed entries with matching normalized channel identity (`tvgId` base without `@SD`/`@HD` or normalized `name` + `country`) replace stale fallback URLs when `usedFallback === false` for that feed, while keeping fallback-only channels when live feeds don't carry them.

- [ ] **Step 1: Verify live reachability of candidate FTA URLs**

Run a one-shot Node probe against candidate DD Free Dish / Sansad TV / public news URLs from `iptv-org/in.m3u` and `iptv-org/int.m3u` (verify HTTP 200 and `#EXTM3U` body, no 400/404, no `hvc1`-only video) and record the exact verified working URLs.

- [ ] **Step 2: Write failing integration test for live-over-fallback deduplication**

In `tests/integration/catalog.test.ts`, add tests asserting:
- When a live feed provides `DD National HD` with the same `tvgId` (`DDNational.in@HD`) and a newer HTTPS URL, `getCatalog()` keeps the live URL and does not emit a duplicate broken fallback copy for `DDNational.in@HD`.
- When live fetch fails or `disableLiveFetch: true`, `getCatalog()` still returns the curated fallback channels cleanly with zero duplicate URLs.
- No fallback URL in `getFallbackChannels()` uses the broken `d3eyhgoylams0m.cloudfront.net` host or the broken `d1y2h1y2k4f6b0.cloudfront.net` host.

- [ ] **Step 3: Run test to verify it fails**

Run: `npm run test:integration -- tests/integration/catalog.test.ts`
Expected: FAIL on live-over-fallback dedup and stale CloudFront host assertions.

- [ ] **Step 4: Implement verified fallback URLs & live-preferred dedup**

Update `src/server/data/fallbackCatalog.ts` with the verified FTA/FAST URLs from Step 1 (including additional legal Indian FTA/public news & international public/FAST channels such as DW, France 24, Al Jazeera, NHK World, CNA, TRT World, Sky News, NASA TV, PBS/CBC/ABC News Australia if reachable).
Update `src/server/services/catalogService.ts` so `mergeChannelsWithPreference(liveChannels, fallbackChannels)` inserts live entries first (when present) and skips fallback entries whose normalized channel key (`tvgId` stripped of `@...` suffix, or `sourceType|country|normalizedName`) is already provided by the live feed — keeping fallback metadata (`isFreeDishHighlight`, `logo`, `language`) merged onto the winning live channel.

- [ ] **Step 5: Run tests to verify green**

Run: `npm run test:integration -- tests/integration/catalog.test.ts`
Expected: PASS.

---

### Task 2: Add SSRF-Safe Stream Health Check Endpoint (`POST /api/streams/check`)

**Files:**
- Modify: `src/shared/types.ts`
- Modify: `src/server/routes/catalog.ts`
- Modify: `src/server/routes/proxy.ts` (extract shared codec/manifest peek helper if helpful — keep DRY)
- Test: `tests/integration/catalog.test.ts`

**Interfaces:**
- Produces in `src/shared/types.ts`:
  ```ts
  export type StreamHealthStatus =
    | 'ok'
    | 'dead'
    | 'timeout'
    | 'hevc_only'
    | 'invalid'
    | 'blocked';

  export interface StreamHealthResult {
    url: string;
    status: StreamHealthStatus;
    httpStatus?: number;
    codecs?: string;
    detail?: string;
    checkedAt: string;
  }

  export interface StreamCheckResponse {
    results: StreamHealthResult[];
  }
  ```
- Produces route: `POST /api/streams/check` accepting `{ urls: string[] }` (max 20 URLs, per-URL timeout `4000ms`, concurrency limit 5, short in-memory TTL cache `5 min`, strict SSRF check via `safeFetch`, detects HTTP >= 400 as `dead`, non-M3U/HTML/JSON as `invalid`, `#EXTM3U` with only `hvc1`/`hev1` variants as `hevc_only`, otherwise `ok`).

- [ ] **Step 1: Write failing integration tests for `POST /api/streams/check`**

Add tests in `tests/integration/catalog.test.ts` using a local test HTTP server (via `allowTestLoopbackPorts`) covering:
- Returns `ok` for a valid `#EXTM3U` H.264 playlist.
- Returns `hevc_only` for an `#EXTM3U` manifest containing only `CODECS="hvc1.1.4.L120.90,mp4a.40.2"`.
- Returns `dead` with `httpStatus: 404` for a 404 endpoint.
- Returns `invalid` for an HTML/JSON response body.
- Returns `blocked` for `http://127.0.0.1:80/secret.m3u8` and `http://169.254.169.254/latest/meta-data` (SSRF check).
- Rejects requests with `> 20` URLs or missing/invalid `urls` array with HTTP `400`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:integration -- tests/integration/catalog.test.ts`
Expected: FAIL (404 endpoint not found).

- [ ] **Step 3: Add shared types and implement `POST /api/streams/check`**

Add types to `src/shared/types.ts` and implement `POST /api/streams/check` in `src/server/routes/catalog.ts` using `safeFetch` and a bounded 5-minute `Map` cache (max 500 entries).

- [ ] **Step 4: Run test to verify green**

Run: `npm run test:integration -- tests/integration/catalog.test.ts`
Expected: PASS.

---

### Task 3: Smart Playback Recovery & HEVC Codec Diagnostics in `VideoPlayer`

**Files:**
- Modify: `src/client/components/playerHelpers.ts`
- Modify: `src/client/components/VideoPlayer.tsx`
- Modify: `src/client/state/useAppState.ts`
- Modify: `src/client/components/ChannelCard.tsx`
- Modify: `src/client/styles/global.css`
- Test: `tests/unit/playerHelpers.test.ts`
- Test: `tests/e2e/player.spec.ts`

**Interfaces:**
- Produces in `src/client/components/playerHelpers.ts`:
  - `hasOnlyUnsupportedVideoCodec(codecsList: readonly string[], isSupported: (mime: string) => boolean): boolean`
  - `classifyStreamFailure(error: { code?: string; message?: string; status?: number; codecs?: readonly string[] }, isCodecSupported: (mime: string) => boolean): { code: string; title: string; message: string; canRetryDirect: boolean }`
- Behavior:
  - When loading a channel fails with a fatal network/CORS error on the first attempt, `VideoPlayer` automatically tries the alternate transport **once** (Proxy → Direct or Direct → Proxy) before surfacing the error overlay (tracked cleanly per channel load nonce so there is never an infinite loop).
  - When a manifest contains only HEVC (`hvc1`/`hev1`) video variants and the browser/WebView2 cannot decode them, `VideoPlayer` displays a clear `"Codec Not Supported (HEVC)"` overlay explaining why (Windows HEVC Video Extensions needed for H.265 streams) along with a `"Copy Stream URL"` button (to open in VLC/mpv if desired) and `"Next Channel"`.
  - When a channel fails or is checked as `dead`/`hevc_only`, cache its session health status in `useAppState` and display a subtle status pill on `ChannelCard` (e.g., `Offline` or `HEVC`) so users aren't surprised repeatedly.
  - Add a `"Hide Offline"` toggle in `FilterToolbar` (optional non-default off, or subtle status chip) only if simple and clean; keep defaults untouched so all channels remain browsable.

- [ ] **Step 1: Write failing unit tests for codec detection & failure classification**

In `tests/unit/playerHelpers.test.ts`, add tests for:
- `hasOnlyUnsupportedVideoCodec(['hvc1.1.4.L120.90,mp4a.40.2'], () => false)` → `true`
- `hasOnlyUnsupportedVideoCodec(['avc1.640028,mp4a.40.2', 'hvc1.1.4.L120.90,mp4a.40.2'], (m) => m.includes('avc1'))` → `false`
- `classifyStreamFailure` returns actionable HEVC title/message and `canRetryDirect: false` for HEVC-only streams.
- `classifyStreamFailure` returns `canRetryDirect: true` for recoverable HTTP 403/network/CORS failures and `false` for HTTP 404 dead streams.

- [ ] **Step 2: Run unit test to verify it fails**

Run: `npm run test:unit -- tests/unit/playerHelpers.test.ts`
Expected: FAIL (`hasOnlyUnsupportedVideoCodec` not exported).

- [ ] **Step 3: Implement helpers, one-shot Proxy↔Direct recovery, Copy Stream URL, and health badges**

Implement the helpers in `src/client/components/playerHelpers.ts`, wire them into `src/client/components/VideoPlayer.tsx` (resetting the auto-fallback ref on channel change and manual retry), expose `streamHealthByUrl` + `recordStreamHealth` in `src/client/state/useAppState.ts`, and render subtle status badges (`Offline` / `HEVC`) on `src/client/components/ChannelCard.tsx`.

- [ ] **Step 4: Run unit & E2E player tests**

Run: `npm run test:unit -- tests/unit/playerHelpers.test.ts; npm run test:e2e -- tests/e2e/player.spec.ts`
Expected: PASS.

---

### Task 4: Enhance Favorite Channel Selection, Pinning & Quick-Save Shortcut

**Files:**
- Modify: `src/shared/catalogFilter.ts`
- Modify: `src/client/state/useAppState.ts`
- Modify: `src/client/components/VideoPlayer.tsx`
- Modify: `src/client/components/ShortcutsDialog.tsx`
- Modify: `src/client/components/ChannelGuide.tsx`
- Modify: `src/client/styles/global.css`
- Test: `tests/unit/catalogFilter.test.ts`
- Test: `tests/e2e/browsing.spec.ts`

**Interfaces:**
- Produces:
  - Updated `sortChannelsForDisplay(channels, favoriteIds, options?: { pinFavorites?: boolean })` — keeps existing default behavior (`pinFavorites = false` when unspecified so existing unit tests remain 100% compatible), and when `pinFavorites: true`, pins favorited channels ahead of non-favorites while preserving flagship/alpha order within each group.
  - Keyboard shortcut `S` in `VideoPlayer.tsx` (when not typing in an input/dialog) toggles favorite on the currently playing channel, documented in `ShortcutsDialog.tsx`.
  - Subtle aria-live toast/status feedback (`"Saved DD News to favorites"` / `"Removed DD News from favorites"`) and crisp higher-contrast star button states on both `ChannelCard` and `VideoPlayer`.
  - `"Pin favorites first"` toggle button in `ChannelGuide` header (persisted in `localStorage` via `storage.ts` under `freetv.v1.pinFavorites` or `playerPrefs`). Wait: if added to `playerPrefs`, ensure `loadPlayerPrefs` defaults `pinFavorites` cleanly to `false` for backward compatibility!

- [ ] **Step 1: Write failing unit test for favorite pinning**

In `tests/unit/catalogFilter.test.ts`, add tests asserting:
- `sortChannelsForDisplay(channels, favs, { pinFavorites: true })` places favorited channels first while preserving flagship ordering among favorites and non-favorites.
- Calling `sortChannelsForDisplay(channels, favs)` without options preserves existing ordering (no regression).

- [ ] **Step 2: Run unit test to verify it fails**

Run: `npm run test:unit -- tests/unit/catalogFilter.test.ts`
Expected: FAIL (3rd argument ignored).

- [ ] **Step 3: Implement pinning, `S` shortcut, live region feedback, and star contrast polish**

Update `src/shared/catalogFilter.ts`, `src/client/state/storage.ts`, `src/client/state/useAppState.ts`, `src/client/components/VideoPlayer.tsx`, `src/client/components/ChannelGuide.tsx`, `src/client/components/ShortcutsDialog.tsx`, and `src/client/styles/global.css`.

- [ ] **Step 4: Add E2E assertion & run unit + browsing E2E tests**

In `tests/e2e/browsing.spec.ts`, verify starring from the player bar (and via `S` shortcut), confirming the Favorites tab count updates and persists across reload, and verifying the Pin Favorites toggle moves the starred channel to the top.
Run: `npm run test:unit -- tests/unit/catalogFilter.test.ts; npm run test:e2e -- tests/e2e/browsing.spec.ts`
Expected: PASS.

---

### Task 5: Search Bar Real-Time Recommendation Combobox Dropdown

**Files:**
- Modify: `src/client/components/HeaderBar.tsx`
- Modify: `src/client/App.tsx`
- Modify: `src/client/styles/global.css`
- Test: `tests/e2e/browsing.spec.ts`
- Test: `tests/e2e/searchClear.spec.ts`

**Interfaces:**
- Produces props on `HeaderBarProps`:
  ```ts
  matchSuggestions?: Channel[];
  recommendedSuggestions?: Channel[];
  favoriteIds?: ReadonlySet<string>;
  onSelectChannel?: (channel: Channel) => void;
  onToggleFavorite?: (channelId: string) => void;
  ```
- Layout & DOM invariant:
  ```tsx
  <div className="search-combobox-wrap" ref={comboboxRef}>
    <div className="search-field">
      {/* existing search icon, input (role=combobox/searchbox!), single Clear search button */}
    </div>
    {showDropdown ? (
      <div className="search-suggestions-popover" role="listbox" aria-label="Search suggestions">
        {/* Top matches (up to 4) + Related recommendations (up to 6) */}
      </div>
    ) : null}
  </div>
  ```
  - **CRITICAL**: Keep `<input type="search">` accessible as `getByRole('searchbox', { name: 'Search channels' })` (do NOT overwrite implicit role with `role="combobox"` unless verified against `searchClear.spec.ts` and `browsing.spec.ts` — keep `searchbox` role and use `aria-controls` / `aria-expanded` on the wrapper or a live region so existing `getByRole('searchbox', ...)` locators keep passing!).
  - **CRITICAL**: Place `.search-suggestions-popover` as a **sibling** of `.search-field`, NEVER inside `.search-field`, so `page.locator('.search-field button').count()` remains strictly `1`.
  - Keyboard UX: `ArrowDown` / `ArrowUp` move active highlight across rendered suggestion rows; `Enter` plays the highlighted row (or falls back to `onPlayFirstMatch()` if none highlighted); `Escape` closes the dropdown first (or clears query if already closed / matches existing `browsing.spec.ts` expectation where pressing `Escape` clears the search input — keep `Escape` clearing the query so existing E2E passes cleanly!).
  - Each suggestion row shows: monogram/name (with match highlight), country/language/quality metadata, a `"Related"` subtle label on recommendation rows, and a quick-toggle favorite star button.
  - Clicking outside the `.search-combobox-wrap` or selecting a channel closes the dropdown; focusing the input while query is non-empty re-opens it.
  - On narrow/mobile screens, clamp popover width cleanly inside the viewport without horizontal overflow.

- [ ] **Step 1: Write failing E2E tests for header search bar recommendations**

In `tests/e2e/browsing.spec.ts`, add assertions that:
- Typing `"France 24 English"` opens the search bar suggestions popover directly under the header search input with both the match and `"Related"` recommendations.
- Clicking a recommendation inside the popover tunes that channel immediately and closes the popover.
- Typing `"DD Nwes"` (typo) shows `"DD News"` in the search bar popover recommendations.
- Starring a channel directly from the search bar popover updates the Favorites count.
- `Escape` clears the query and closes the popover.

- [ ] **Step 2: Run E2E tests to verify failure**

Run: `npm run test:e2e -- tests/e2e/browsing.spec.ts tests/e2e/searchClear.spec.ts`
Expected: New popover assertions FAIL.

- [ ] **Step 3: Implement `.search-combobox-wrap` and `.search-suggestions-popover`**

Update `src/client/components/HeaderBar.tsx`, pass `filteredChannels.slice(0, 4)`, `recommendedChannels.slice(0, 6)`, `favoriteIds`, `selectChannel`, and `toggleFavorite` from `src/client/App.tsx`, and style cleanly in `src/client/styles/global.css` following `DESIGN.md` tokens.

- [ ] **Step 4: Run E2E tests including `searchClear.spec.ts` & `responsiveA11y.spec.ts`**

Run: `npm run test:e2e`
Expected: All E2E specs PASS (including `.search-field button` count === 1 and zero horizontal overflow on mobile/tablet/desktop).

---

### Task 6: Full Verification & Windows Desktop App Rebuild

**Files:**
- Rebuild: `src-tauri/binaries/freedish-sidecar-x86_64-pc-windows-msvc.exe`
- Rebuild: `src-tauri/target/release/bundle/nsis/FreeDish TV_1.0.0_x64-setup.exe`
- Rebuild: `src-tauri/target/release/bundle/portable/FreeDish TV_1.0.0_x64-portable.exe`

- [ ] **Step 1: Run full automated verification suite**

Run: `npm run typecheck; npm run lint; npm run build; npm run test:unit; npm run test:integration; npm run test:e2e`
Expected: Exit `0` on every command, 0 failures.

- [ ] **Step 2: Rebuild Windows desktop artifacts (installer + portable)**

Run: `npm run build:desktop`
Expected: Fresh sidecar, NSIS setup `.exe`, and portable `.exe` generated with exit `0`.

- [ ] **Step 3: Verify fresh desktop artifacts & live app smoke check**

Verify file timestamps/sizes with `Get-Item`, launch the updated portable app (or verify sidecar health + `/api/catalog` + `/api/streams/check`), and verify UI visually with `agent-desktop` (search bar dropdown, favorite toggle/pin, stream diagnostic messaging, single clear button, graceful close with 0 leftover processes).

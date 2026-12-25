# Disney Playback, Pakistani Channel Removal, Security Remediation & Desktop Rebuild Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix Disney channel buffering/playback failure (working public stream + player stall recovery), remove all Pakistani channels from the catalog and parser, remediate all security and dependency vulnerabilities across client, server/SSRF proxy, and Tauri desktop, and rebuild and verify the Windows desktop packages via `agent-desktop`.

**Architecture:** Four disjoint-file tasks matching Milestones M1–M4 of `SPEC.md`: (1) server/shared catalog filtering & verified working Disney stream ingestion, (2) client HLS startup stall recovery, auth header scoping, and upload/logo hardening, (3) server/proxy/SSRF hardening with per-launch sidecar token and DNS-rebinding defense, and (4) Tauri Rust sidecar hardening, CSP tightening, `vitest` dependency upgrade, and full Windows desktop rebuild + `agent-desktop` live verification.

**Tech Stack:** TypeScript 5.8, React 19, Vite 6, Express 4, hls.js 1.6, Vitest 4.1.12, Playwright 1.51, Tauri v2 (Rust) + Node 22+ SEA sidecar.

**Spec:** `C:\Users\Anushka12\.gemini\antigravity\scratch\teamwork\d8b9dd6e-17b8-4c79-90b9-eb92e87339e6\.agents\teamwork\SPEC.md`

---

## Global Constraints

- Shell is Windows PowerShell 5.1: chain commands with `;` and inspect `$LASTEXITCODE`, never `&&` or `||`.
- **R5 Guardrails (Non-Negotiable):** Do NOT modify `website/`, `tests/unit/website.test.ts`, or unrelated code/features; do NOT restart `127.0.0.1:4173`; do NOT commit or push; do NOT disturb unrelated open windows (Edge, File Explorer, Antigravity) beyond testing FreeDish TV via `agent-desktop`.
- Preserve `initApiBaseUrl()` single-call `window.__TAURI_INTERNALS__.invoke('get_backend_url')` contract and `/^http:\/\/127\.0\.0\.1:\d+$/` validation (`tests/unit/apiBaseUrl.test.ts`).
- Preserve `.search-field button` count strictly `=== 1` and `role="searchbox"` (`tests/e2e/searchClear.spec.ts`, `tests/e2e/browsing.spec.ts`).
- Preserve `buildSmoothHlsConfig()` assertions (`enableWorker: true`, `lowLatencyMode: false`, `liveSyncDurationCount >= 4`, `liveMaxLatencyDurationCount >= 10`, `maxBufferLength >= 30`, `maxMaxBufferLength >= 60`, `fragLoadingMaxRetry >= 4`) in `tests/unit/playerHelpers.test.ts`.
- Preserve `sortChannelsForDisplay(channels, favs)` default ordering when called without options (`tests/unit/catalogFilter.test.ts`).
- Follow strict TDD: write failing test → run and verify failure → implement minimal fix → run and verify pass.

## Review Focus

1. **Direct Mode Token Isolation (`SEC-01`)**: Toggling `Switch to Direct` on any channel must NEVER send `X-FreeDish-Token` to external stream CDNs (would leak the sidecar secret and fail CORS preflight); `xhrSetup`/`fetchSetup` attaches `X-FreeDish-Token` strictly when `getApiBaseUrl()` is non-empty and the request URL starts with `${getApiBaseUrl()}/api/`.
2. **Slow Working Streams vs Hung Streams (`R1`)**: A working stream with slow initial segment latency (11–16s, e.g., `rundle.tv`) or paused/autoplay-blocked video (`NotAllowedError`) must NOT be prematurely killed by the startup stall watchdog (`20_000 ms` armed only while `!video.paused`), whereas broken Astra streams returning repeated `ERR_CONTENT_LENGTH_MISMATCH` / empty segments (`>= 4` consecutive errors with `buffered.length === 0`) fail fast without looping.
3. **DNS Rebinding & Unauthenticated Local Proxy (`SEC-01` / `SEC-03`)**: Requests to `/api/*` with a non-loopback `Host` header (e.g. `Host: evil.rebind.com:4170`) return `403 SSRF_BLOCKED`; when `FREEDISH_SIDECAR_TOKEN` is active, missing/mismatched `X-FreeDish-Token` returns `401 INVALID_URL` using SHA-256 + `timingSafeEqual` (no `RangeError` on mismatched lengths), and `/api/proxy` restricts CORS to `TRUSTED_DESKTOP_ORIGIN_RE` with `Vary: Origin`.
4. **Same-Origin Proxy XSS & Idle Slowloris (`SEC-02` / `SEC-06`)**: Upstream `image/svg+xml`, `text/javascript`, `application/pdf`, `<svg...`, or `<script...` payloads are rejected (`502 INVALID_STREAM_CONTENT`), all proxied responses include `X-Content-Type-Options: nosniff` + `Content-Security-Policy: default-src 'none'; sandbox` + `X-Frame-Options: DENY`, and binary `pipe(res)` closes cleanly on per-chunk inactivity timeout.
5. **Release Sidecar Env & Pak Exclusion Completeness (`SEC-07` / `R2`)**: Release desktop builds explicitly strip `ALLOW_LOOPBACK_PROXY` and `PROXY_ALLOW_LOCAL_TEST_PORTS` from the spawned sidecar environment (`env_remove`), and zero Pakistani channels (`country === 'Pakistan'`, `.pk` `tvgId`, `mjunoon.tv`, Pakistani broadcasters) survive into either live or fallback catalogs (while Indian Doordarshan channels `DD Kashir` and `DD Urdu` with `country: 'India'` remain intact).

---

### Task 1 (M1): Working Disney Stream, Pakistani Channel Removal & M3U Parser Hardening

**Files:**
- Modify: `src/shared/m3uParser.ts`
- Modify: `src/server/data/fallbackCatalog.ts`
- Modify: `src/server/services/catalogService.ts`
- Test: `tests/unit/m3uParser.test.ts`
- Test: `tests/unit/catalogFilter.test.ts`
- Test: `tests/integration/catalog.test.ts`

**Interfaces:**
- Consumes: `Channel`, `CatalogResponse`, `parseM3U`, `normalizeHttpUrl`, `extractFacets`
- Produces:
  - `normalizeHttpUrl(raw: string): string | null` (in `src/shared/m3uParser.ts`) rejecting embedded `user:pass@` authority credentials
  - `COUNTRY_CODE_MAP` (in `src/shared/m3uParser.ts`) with `pk: 'Pakistan'` removed
  - `CURATED_INTERNATIONAL_M3U` (in `src/server/data/fallbackCatalog.ts`) including `Disney Channel` (`http://edge02.cdn.omxx.net/live/en/us/unit/disney_channel/index.m3u8`)
  - `isExcludedPakistaniChannel(channel: Channel): boolean` & `isBrokenLiveHost(rawUrl: string): boolean` (in `src/server/services/catalogService.ts`)

- [ ] **Step 1: Write failing unit tests in `tests/unit/m3uParser.test.ts` and `tests/unit/catalogFilter.test.ts`**

  In `tests/unit/m3uParser.test.ts`:
  - Assert `normalizeHttpUrl('https://user:pass@example.com/live.m3u8')` returns `null` and `parseM3U` skips credentialed stream/logo/referrer URLs.
  - Assert `parseM3U('#EXTM3U\n#EXTINF:-1 tvg-id="Geo.pk@SD" tvg-country="PK",Geo News\nhttps://example.com/geo.m3u8', { sourceType: 'international' }).channels[0].country` does NOT equal `'Pakistan'`.
  - Assert `parseM3U` with `#EXTINF:-1 __proto__="polluted" constructor="bad",Safe\nhttps://example.com/ok.m3u8` completes cleanly without polluting `Object.prototype`.

  In `tests/unit/catalogFilter.test.ts`:
  - Assert `extractFacets(getFallbackChannels().freedish.concat(getFallbackChannels().international)).countries` does NOT include `'Pakistan'`.

- [ ] **Step 2: Write failing integration tests in `tests/integration/catalog.test.ts`**

  Add tests asserting:
  - When a mock live `int.m3u` feed includes `Cartoon Network (Pakistan)` (`CartoonNetwork.pk@SD`, `tvg-country="Pakistan"`), `HarPal Geo` (`HarPalGeo.pk@SD`, `5centscdn.com/harPalGeo`), `Hum TV SD` (`HumTV.pk@SD`, `cdn4.mjunoon.tv:8087`), and a Pakistani PTV/ARY entry, `CatalogService.getCatalog()` returns **0 channels** matching `country === 'Pakistan'`, `.pk` `tvgId`, `mjunoon.tv`, or Pakistani broadcaster names, while retaining Indian `DD Kashir` and `DD Urdu` (`country === 'India'`).
  - When a mock live feed includes broken `Disney International HD` (`http://58.147.140.106:8000/play/a0bi/index.m3u8`) and `403` `Disney Channel Latin America South` (`https://bantel-cdn1.iptvperu.tv:1936/btnscrtn/disney-channel-key/chunks.m3u8`), `CatalogService.getCatalog()` excludes `58.147.140.106` and `bantel-cdn1.iptvperu.tv`, retains working `Disney Channel` (`http://edge02.cdn.omxx.net/live/en/us/unit/disney_channel/index.m3u8`), and keeps it above the 1,500-channel cap.
  - In `DISABLE_LIVE_FETCH=1` fallback mode, `GET /api/catalog` includes working `Disney Channel` (`edge02.cdn.omxx.net`) and 0 Pakistani channels.

- [ ] **Step 3: Run tests to verify RED failure**

  Run: `npm run test:unit -- tests/unit/m3uParser.test.ts tests/unit/catalogFilter.test.ts; npm run test:integration -- tests/integration/catalog.test.ts`
  Expected: FAIL on credentialed URL rejection, Pakistan removal, and Disney host filtering/presence.

- [ ] **Step 4: Implement Task 1 fixes**

  1. `src/shared/m3uParser.ts`:
     - Remove `pk: 'Pakistan'` from `COUNTRY_CODE_MAP`.
     - In `normalizeHttpUrl`, reject `atIdx !== -1` (embedded `user:pass@`) by returning `null`.
     - In `parseExtInf`, initialize `const attrs: Record<string, string> = Object.create(null);`.
  2. `src/server/data/fallbackCatalog.ts`:
     - Add to `CURATED_INTERNATIONAL_M3U`:
       ```m3u
       #EXTINF:-1 tvg-id="DisneyChannel.us@SD" tvg-logo="https://upload.wikimedia.org/wikipedia/commons/thumb/f/ff/2024_Disney_Channel_text_logo.svg/960px-2024_Disney_Channel_text_logo.svg.png" tvg-country="United States" tvg-language="English" group-title="Kids",Disney Channel (720p)
       http://edge02.cdn.omxx.net/live/en/us/unit/disney_channel/index.m3u8
       ```
  3. `src/server/services/catalogService.ts`:
     - Add `BROKEN_LIVE_HOSTS = new Set(['58.147.140.106', 'bantel-cdn1.iptvperu.tv'])` and `isBrokenLiveHost(rawUrl: string): boolean`.
     - Implement `isExcludedPakistaniChannel(channel: Channel): boolean` checking `country` (`pakistan` / `pk`), `tvgId` (`/\.pk(?:@|$)/i`), `name`/`rawName` (`/\bpakistan\b/i` and Pakistani broadcaster regex `geo|harpal geo|ary|hum|samaa|ptv|dunya|express news|bol|dawn news|92 news|aaj news|neo news|abb takk|24 news hd|city 42|lahore news|discover pakistan|madani channel`), and hostnames (`mjunoon.tv`, `*.pk`).
     - Filter parsed live channels and fallback channels through `!isExcludedPakistaniChannel(ch) && !isBrokenLiveHost(ch.url)`.
     - In `scoreChannelForCap(ch)`, add `+150` bonus for `edge02.cdn.omxx.net` / `Kids` verified channels so live `Disney Channel Scandinavia` and `Disney Channel` are never evicted by the 1,500 cap.

- [ ] **Step 5: Run tests to verify GREEN**

  Run: `npm run test:unit -- tests/unit/m3uParser.test.ts tests/unit/catalogFilter.test.ts; npm run test:integration -- tests/integration/catalog.test.ts`
  Expected: PASS.

---

### Task 2 (M2): Client Playback Stall Recovery & Client Security Hardening

**Files:**
- Modify: `index.html`
- Modify: `src/client/api/baseUrl.ts`
- Modify: `src/client/main.tsx`
- Modify: `src/client/state/storage.ts`
- Modify: `src/client/state/useAppState.ts`
- Modify: `src/client/components/playerHelpers.ts`
- Modify: `src/client/components/VideoPlayer.tsx`
- Modify: `src/client/components/ChannelCard.tsx`
- Modify: `src/client/components/PlaylistImportDialog.tsx`
- Test: `tests/unit/apiBaseUrl.test.ts`
- Test: `tests/unit/playerHelpers.test.ts`
- Test: `tests/e2e/player.spec.ts`

**Interfaces:**
- Consumes: `initApiBaseUrl`, `getApiBaseUrl`, `resolveApiUrl` (preserved signatures in `baseUrl.ts`)
- Produces:
  - `initApiAuthToken(): Promise<string>`, `getApiAuthHeaders(): Record<string, string>`, `resetApiAuthTokenForTest(): void` in `src/client/api/baseUrl.ts`
  - `isSafePublicLogoUrl(rawUrl: string): boolean` in `src/client/components/playerHelpers.ts`
  - `buildSmoothHlsConfig()` updated with `startFragPrefetch: true`
  - `classifyStreamFailure(...)` handling `STREAM_STALLED` / `FRAG_STALL_ERROR` with `canRetryDirect: false`

- [ ] **Step 1: Write failing unit tests in `tests/unit/apiBaseUrl.test.ts` and `tests/unit/playerHelpers.test.ts`**

  In `tests/unit/apiBaseUrl.test.ts`:
  - Assert existing `initApiBaseUrl()` tests remain unmodified and passing (`invoke` called 1x with `'get_backend_url'`).
  - Assert `initApiAuthToken()` calls `invoke('get_backend_token')` in Tauri runtime and `getApiAuthHeaders()` returns `{ 'X-FreeDish-Token': '<token>' }`, while returning `{}` in non-Tauri runtime.

  In `tests/unit/playerHelpers.test.ts`:
  - Assert `buildSmoothHlsConfig().startFragPrefetch === true` (while preserving all existing assertions).
  - Assert `isSafePublicLogoUrl` accepts `https://upload.wikimedia.org/logo.png` and rejects `javascript:alert(1)`, `data:image/png;base64,...`, `https://user:pass@cdn.com/a.png`, `http://127.0.0.1:4170/a.png`, `http://2130706433/a.png`, `http://100.64.0.1/a.png`, `http://192.168.1.1/a.png`, `http://169.254.169.254/a.png`, `http://[::1]/a.png`, `http://[fe80::1]/a.png`, `http://[::ffff:127.0.0.1]/a.png`, `http://localhost/a.png`, `http://nas.local/a.png`.
  - Assert `classifyStreamFailure({ code: 'STREAM_STALLED', message: '...' }, () => true)` returns `canRetryDirect: false`.

- [ ] **Step 2: Write failing E2E test in `tests/e2e/player.spec.ts`**

  - Add a test importing a local playlist entry pointing to `${hlsServer.baseUrl}/hang` (or a repeated-failing segment route) and asserting that instead of spinning `"Buffering…"` forever, the player surfaces the `[role="alert"]` recovery overlay (`Stream Unavailable`) with `Retry Stream`, `Switch to Direct`, `Copy Stream URL`, and `Next Channel` buttons without throwing `pageerror`.

- [ ] **Step 3: Run unit & E2E tests to verify RED failure**

  Run: `npm run test:unit -- tests/unit/apiBaseUrl.test.ts tests/unit/playerHelpers.test.ts; npm run test:e2e -- tests/e2e/player.spec.ts`
  Expected: FAIL (`initApiAuthToken`, `isSafePublicLogoUrl` missing; `/hang` stays spinning beyond timeout).

- [ ] **Step 4: Implement Task 2 fixes**

  1. `index.html`: Remove lines 12–17 (`fonts.googleapis.com` and `fonts.gstatic.com` `<link>` tags) so the app runs completely offline with zero third-party telemetry.
  2. `src/client/api/baseUrl.ts` & `src/client/main.tsx`:
     - Add `initApiAuthToken()`, `getApiAuthHeaders()`, `resetApiAuthTokenForTest()`.
     - In `main.tsx` `bootstrapTauriApp()`, call `Promise.all([initApiBaseUrl(), initApiAuthToken()])`.
  3. `src/client/components/playerHelpers.ts`:
     - Implement `isSafePublicLogoUrl(rawUrl: string): boolean`: parse with `new URL(rawUrl)` first (resolving decimal/octal/hex IPv4 and normalizing IPv6), reject non-`http:`/`https:`, reject `username`/`password`, block `localhost`, `*.localhost`, `*.local`, `*.internal`, CGNAT `100.64.0.0/10`, private/loopback/link-local/unspecified IPv4 (`0/8`, `10/8`, `127/8`, `169.254/16`, `172.16/12`, `192.168/16`), and IPv6 `[::]`, `[::1]`, `[fe80:*`, `[fc*`, `[fd*`, `[::ffff:*`.
     - Add `startFragPrefetch: true` to `buildSmoothHlsConfig()`.
     - In `classifyStreamFailure`, treat `STREAM_STALLED` and `FRAG_STALL_ERROR` as `canRetryDirect: false`.
  4. `src/client/components/VideoPlayer.tsx`:
     - In `new Hls(...)` config, pass `xhrSetup` (and `fetchSetup` if supported) that sets `X-FreeDish-Token` **only** when `getApiBaseUrl()` is non-empty and the request URL starts with `${getApiBaseUrl()}/api/`.
     - Track `hasRenderedFrameRef`, `consecutiveFragErrorsRef`, and `stallTimerRef`:
       - Reset `consecutiveFragErrorsRef = 0` and clear `stallTimerRef` on `Hls.Events.FRAG_BUFFERED`, `playing`, and `timeupdate` (`currentTime > 0`).
       - On non-fatal `FRAG_LOAD_ERROR` / `FRAG_LOAD_TIMEOUT` / `FRAG_PARSING_ERROR`: if `video.buffered.length === 0`, increment `consecutiveFragErrorsRef`; at `>= 4`, abort `hls.js`, call `onStreamHealthRef.current?.(channel.url, 'dead')`, and transition to error state (`STREAM_STALLED`).
       - Arm `20_000 ms` pure-idle startup stall timer only when `!video.paused && !hasRenderedFrameRef.current`; cancel on `pause` / `NotAllowedError` / unmount / channel switch; if it fires while `video.readyState < 2 && video.buffered.length === 0`, abort `hls.js`, mark `'timeout'`, and show `STREAM_STALLED` recovery card.
     - Gate `channel.logo` rendering with `isSafePublicLogoUrl(channel.logo)`.
  5. `src/client/components/ChannelCard.tsx`: Gate `channel.logo` rendering with `isSafePublicLogoUrl(channel.logo)`.
  6. `src/client/state/useAppState.ts` & `src/client/components/PlaylistImportDialog.tsx`:
     - Include `...getApiAuthHeaders()` on `/api/catalog` and `/api/playlists/fetch` `fetch` calls.
     - In `PlaylistImportDialog.tsx` `handleFileChange`, reject files with `file.size > 5 * 1024 * 1024` before calling `file.text()`.
  7. `src/client/state/storage.ts`: Cap `loadLastChannelId()` length to 256 chars and `loadPlaylists()` to max 25 records / `rawContent.length <= 5 * 1024 * 1024`.

- [ ] **Step 5: Run unit & E2E tests to verify GREEN**

  Run: `npm run build; npm run test:unit -- tests/unit/apiBaseUrl.test.ts tests/unit/playerHelpers.test.ts; npm run test:e2e -- tests/e2e/player.spec.ts tests/e2e/searchClear.spec.ts tests/e2e/responsiveA11y.spec.ts`
  Expected: PASS.

---

### Task 3 (M3): Server, Proxy & SSRF Security Hardening

**Files:**
- Modify: `src/server/security/ssrf.ts`
- Modify: `src/server/routes/proxy.ts`
- Modify: `src/server/routes/catalog.ts`
- Modify: `src/server/app.ts`
- Modify: `src/server/sidecar.ts`
- Test: `tests/integration/proxy.test.ts`
- Test: `tests/integration/challenger.test.ts`
- Test: `tests/integration/sidecar.test.ts`

**Interfaces:**
- Consumes: `ProxyErrorBody`, `SsrfPolicyOptions`
- Produces:
  - `AppOptions` in `src/server/app.ts` extended with `sidecarToken?: string`
  - `ProxyRouterOptions` in `src/server/routes/proxy.ts` extended with `sidecarToken?: string`
  - Host header allowlist middleware (`/^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i` -> `403` `SSRF_BLOCKED`)
  - Constant-time `X-FreeDish-Token` verification (`crypto.createHash('sha256')` + `crypto.timingSafeEqual`) when `sidecarToken` is non-empty (`401` `INVALID_URL`)

- [ ] **Step 1: Write failing integration tests in `tests/integration/proxy.test.ts`, `tests/integration/challenger.test.ts`, and `tests/integration/sidecar.test.ts`**

  - `tests/integration/proxy.test.ts`:
    - Assert upstream `Content-Type: image/svg+xml`, `text/javascript`, `application/pdf`, `text/css`, and disguised `<svg onload=alert(1)>` / `<script>alert(1)</script>` are rejected with `502 INVALID_STREAM_CONTENT`.
    - Assert valid proxied responses include `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and `X-Frame-Options: DENY`.
    - Assert `rewriteHlsPlaylist` neutralizes `#EXT-X-KEY:URI="javascript:alert(1)"` to `URI=""` and skips/comments out `file:///etc/passwd` segment lines.
    - Assert invalid `Range: bytes=0-10\r\nX-Injected: 1` or non-bytes `Range` is dropped cleanly instead of forwarded.
  - `tests/integration/challenger.test.ts`:
    - Assert SSRF blocking on IPv6 `fec0::1` (site-local), `64:ff9b::7f00:1` (NAT64), `2002:7f00:1::` (6to4), `2001:0::1` (Teredo), `100::1` (Discard), `2001:db8::1` (Doc), and dangerous ports (`http://93.184.216.34:22/`, `http://93.184.216.34:3306/`, `http://93.184.216.34:6379/`) -> `403 SSRF_BLOCKED`.
    - Assert binary streaming idle timeout aborts a stalled upstream that sends headers + 10 bytes then hangs beyond `proxyTimeoutMs`.
  - `tests/integration/sidecar.test.ts`:
    - Assert requests with `Host: evil.rebind.com:4170` return `403 SSRF_BLOCKED`.
    - Assert when `sidecarToken` (`FREEDISH_SIDECAR_TOKEN`) is configured: `/api/health` returns `200`; `/api/catalog` & `/api/proxy` without or with wrong/short `X-FreeDish-Token` return `401 INVALID_URL` (no `RangeError`); valid `X-FreeDish-Token` returns `200`; `/api/proxy` emits `Access-Control-Allow-Origin: http://tauri.localhost` + `Vary: Origin` (never `*`) for trusted origin and omits ACAO for `https://evil.example`.

- [ ] **Step 2: Run integration tests to verify RED failure**

  Run: `npm run test:integration`
  Expected: FAIL on new security assertions.

- [ ] **Step 3: Implement Task 3 fixes**

  1. `src/server/security/ssrf.ts`:
     - In `isBlockedIp`, block `fec0::/10`, `64:ff9b::/96`, `64:ff9b:1::/48`, `2002::/16`, `2001::/32`, `2001:2::/48`, `2001:20::/28`, `2001:db8::/32`, `100::/64`, `::ffff:0:0:0/96`.
     - In `validateUpstreamUrl`, when `!loopbackTestAllowed`, block ports `< 1024` except `80` and `443`, plus `1433, 3306, 3389, 5432, 6379, 9200, 11211, 27017` (`SSRF_BLOCKED`).
  2. `src/server/routes/proxy.ts` & `src/server/routes/catalog.ts`:
     - Add `image/svg+xml`, `application/javascript`, `text/javascript`, `application/ecmascript`, `text/ecmascript`, `application/pdf`, `text/css`, `application/x-shockwave-flash` to `REJECTED_MIME_PREFIXES`, and `<svg` / `<script` to `looksLikeMarkupOrJson`.
     - Emit `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `X-Frame-Options: DENY` on proxied responses.
     - Accept `sidecarToken?: string` in `ProxyRouterOptions`; update `applyCorsHeaders(req, res, sidecarToken)` to restrict `Access-Control-Allow-Origin` to `TRUSTED_DESKTOP_ORIGIN_RE` + `Vary: Origin` + `X-FreeDish-Token` in `Access-Control-Allow-Headers` when `sidecarToken` is non-empty, preserving `*` only when `sidecarToken` is unset.
     - Validate `Range` against `/^bytes=\d*-\d*(?:,\s*\d*-\d*)*$/i`, cap `ua <= 512` and `ref <= 2048`.
     - Cap `rewriteHlsPlaylist` output at `16 * 1024 * 1024` bytes (`PAYLOAD_TOO_LARGE`); neutralize blocked non-`http(s)` `URI="..."` attributes to `URI=""` and emit `# blocked-uri` for blocked segment lines.
     - Add a per-chunk inactivity/idle timer (`timeoutMs`) during binary `pipe(res)`, reset on `bodyStream.on('data', ...)` and cleared on `end`/`close`/`error`/`finish`.
  3. `src/server/app.ts` & `src/server/sidecar.ts`:
     - Set `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, and `Content-Security-Policy: frame-ancestors 'none'` on API/static responses.
     - Validate `req.headers.host` on `/api` against `/^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i`, returning `403` `SSRF_BLOCKED`.
     - Enforce `sidecarToken = options.sidecarToken ?? process.env.FREEDISH_SIDECAR_TOKEN` on `/api/*` (skipping `OPTIONS` and `/api/health`) using SHA-256 digests (`crypto.createHash('sha256').update(val).digest()`) and `crypto.timingSafeEqual` (`401` `INVALID_URL`).
     - Pass `sidecarToken` into `createProxyRouter`.

- [ ] **Step 4: Run integration tests to verify GREEN**

  Run: `npm run build; npm run test:integration`
  Expected: PASS (all existing + new security tests).

---

### Task 4 (M4): Tauri Desktop Hardening, Dependency Upgrade, Rebuild & Live Verification

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `src-tauri/tauri.conf.json`
- Modify: `src-tauri/Cargo.toml`
- Modify: `src-tauri/Cargo.lock`
- Modify: `src-tauri/src/lib.rs`
- Modify: `src-tauri/src/sidecar.rs`

**Interfaces:**
- Consumes: `FREEDISH_SIDECAR_TOKEN` env contract (Task 3), `get_backend_token` IPC contract (Task 2)
- Produces:
  - `#[tauri::command] async fn get_backend_token(state: tauri::State<'_, SidecarState>) -> Result<String, String>` in `src-tauri/src/lib.rs`
  - Rebuilt `src-tauri/binaries/freedish-sidecar-x86_64-pc-windows-msvc.exe`
  - Rebuilt `src-tauri/target/release/bundle/nsis/FreeDish TV_1.0.0_x64-setup.exe`
  - Rebuilt `src-tauri/target/release/bundle/portable/FreeDish TV_1.0.0_x64-portable.exe`

- [ ] **Step 1: Upgrade `vitest` to `^4.1.12` and verify `npm audit` clears all advisories**

  Update `devDependencies.vitest` in `package.json` to `^4.1.12`, run `npm install`, and run:
  `npm audit; npm run typecheck; npm run lint; npm run test:unit; npm run test:integration`
  Expected: `found 0 vulnerabilities` and all checks exit `0`.

- [ ] **Step 2: Harden `src-tauri/Cargo.toml`, `src-tauri/src/sidecar.rs`, `src-tauri/src/lib.rs`, and `src-tauri/tauri.conf.json`**

  1. `src-tauri/Cargo.toml`: Add `sha2 = "0.10"` (and `getrandom = "0.3"` or use Windows `BCryptGenRandom` via `windows-sys` / `rand` to generate 32 random bytes cleanly).
  2. `src-tauri/src/sidecar.rs`:
     - Generate a 64-char hex CSPRNG `token: String` per `SidecarState::spawn`, store `token` in `SidecarState`, pass `cmd.env("FREEDISH_SIDECAR_TOKEN", &token)`, and expose `pub fn token(&self) -> &str`.
     - In `#[cfg(not(debug_assertions))]` release builds, explicitly call `cmd.env_remove("ALLOW_LOOPBACK_PROXY")` and `cmd.env_remove("PROXY_ALLOW_LOCAL_TEST_PORTS")` (and gate `FORWARDED_ENV_VARS` test ports behind `#[cfg(debug_assertions)]`).
     - Replace `fnv1a_64_bytes` / `fnv1a_64_file` with `sha2::Sha256` verification in `extract_embedded_sidecar`.
  3. `src-tauri/src/lib.rs`: Add `#[tauri::command] async fn get_backend_token(state: tauri::State<'_, SidecarState>) -> Result<String, String>` and register it in `tauri::generate_handler![get_backend_url, get_backend_token]`.
  4. `src-tauri/tauri.conf.json`: Update `app.security.csp` to remove `https://fonts.googleapis.com` and `https://fonts.gstatic.com`, and add `object-src 'none'; base-uri 'self'; form-action 'self'` (keeping `style-src 'self' 'unsafe-inline'` for React styles and omitting `frame-ancestors` from `<meta>` CSP).

- [ ] **Step 3: Run full automated suite and rebuild Windows desktop packages**

  Run:
  `npm run typecheck; npm run lint; npm run build; npm run test:unit; npm run test:integration; npm run test:e2e; npm run build:desktop`
  Expected: All suites pass with exit `0`, and fresh `FreeDish TV_1.0.0_x64-setup.exe` and `FreeDish TV_1.0.0_x64-portable.exe` are generated.

- [ ] **Step 4: Verify live desktop playback & Pakistan removal via `agent-desktop`**

  1. Launch `src-tauri/target/release/bundle/portable/FreeDish TV_1.0.0_x64-portable.exe` and capture accessibility snapshot with `agent-desktop`.
  2. Inspect the Country filter dropdown: confirm `'Pakistan'` is absent.
  3. Search `"Pakistan"` → confirm 0 results; search `"Disney"` → click `Disney Channel`, wait 5–8 seconds, capture snapshot/screenshot and verify live playback starts without getting stuck on `"Buffering…"` or showing `Stream Unavailable`.
  4. Close the FreeDish TV window cleanly and verify 0 remaining `freedish-tv.exe` or `freedish-sidecar.exe` processes, leaving `127.0.0.1:4173`, `website/`, `tests/unit/website.test.ts`, and unrelated user windows untouched.

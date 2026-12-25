import { expect, test } from '@playwright/test';
import {
  startHlsTestServer,
  type HlsTestServer,
} from './fixtures/hlsTestServer.js';

let hlsServer: HlsTestServer;

test.beforeAll(async () => {
  hlsServer = await startHlsTestServer();
});

test.afterAll(async () => {
  await hlsServer.close();
});

test.describe('1080p HLS Video Player E2E', () => {
  test('plays multi-res HLS stream through /api/proxy, switches 1080p/360p/Auto, controls, tracks, and shortcuts', async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    // Spy on requestFullscreen and requestPictureInPicture so headless Chromium
    // restrictions never mask verifying genuine DOM API invocations.
    await page.addInitScript(() => {
      const w = window as unknown as {
        __fullscreenCalls: number;
        __fullscreenPromise?: Promise<void>;
        __pipCalls: number;
      };
      w.__fullscreenCalls = 0;
      w.__pipCalls = 0;

      const origReqFs = HTMLElement.prototype.requestFullscreen;
      HTMLElement.prototype.requestFullscreen = function (...args) {
        w.__fullscreenCalls += 1;
        if (typeof origReqFs === 'function') {
          const p = origReqFs.apply(this, args).catch(() => undefined);
          w.__fullscreenPromise = p;
          return p;
        }
        return Promise.resolve();
      };

      const origReqPip = HTMLVideoElement.prototype.requestPictureInPicture;
      HTMLVideoElement.prototype.requestPictureInPicture = function () {
        w.__pipCalls += 1;
        if (typeof origReqPip === 'function') {
          return origReqPip.call(this).catch(() => ({} as PictureInPictureWindow));
        }
        return Promise.resolve({} as PictureInPictureWindow);
      };
    });

    await page.goto('/');

    // Import our local 12s multi-resolution HLS test playlist via Import M3U URL
    await page.getByRole('button', { name: 'Import M3U' }).click();
    const dialog = page.locator('dialog[open]');
    await expect(dialog).toBeVisible();

    await dialog.getByLabel('Playlist Name (optional)').fill('E2E Multi-Res Signal');
    await dialog
      .getByLabel('M3U / M3U8 Playlist URL')
      .fill(`${hlsServer.baseUrl}/test-playlist.m3u`);
    await dialog.getByRole('button', { name: 'Import Playlist URL' }).click();

    await expect(dialog).toBeHidden();

    // Select the Test Multi-Res 1080p channel
    const testChannelCard = page.locator('.channel-card-main', {
      hasText: 'Test Multi-Res 1080p',
    });
    await expect(testChannelCard).toBeVisible();
    await testChannelCard.click();

    const video = page.locator('video.player-video');
    await expect(video).toBeVisible();

    // Confirm playback starts through /api/proxy and frames advance
    await expect
      .poll(
        async () =>
          video.evaluate((el: HTMLVideoElement) => ({
            paused: el.paused,
            currentTime: el.currentTime,
            readyState: el.readyState,
            duration: el.duration,
          })),
        { timeout: 15_000 },
      )
      .toMatchObject({ paused: false });

    await expect
      .poll(async () => video.evaluate((el: HTMLVideoElement) => el.currentTime), {
        timeout: 10_000,
      })
      .toBeGreaterThan(0.3);

    // Quality selector exposes Auto (ABR), 1080p, 720p, 480p, 360p
    const qualitySelect = page.getByLabel('Video quality');
    await expect(qualitySelect).toBeEnabled();
    const qualityLabels = await qualitySelect
      .locator('option')
      .allTextContents();
    expect(qualityLabels).toEqual(
      expect.arrayContaining(['Auto (ABR)', '1080p', '720p', '480p', '360p']),
    );

    // Switch to 1080p and verify videoHeight === 1080
    await qualitySelect.selectOption({ label: '1080p' });
    await expect
      .poll(async () => video.evaluate((el: HTMLVideoElement) => el.videoHeight), {
        timeout: 15_000,
      })
      .toBe(1080);

    // Switch to 360p and verify videoHeight === 360
    await qualitySelect.selectOption({ label: '360p' });
    await expect
      .poll(async () => video.evaluate((el: HTMLVideoElement) => el.videoHeight), {
        timeout: 15_000,
      })
      .toBe(360);

    // Switch back to Auto (ABR)
    await qualitySelect.selectOption({ label: 'Auto (ABR)' });
    await expect(qualitySelect).toHaveValue('-1');

    // Play / Pause button
    const pauseBtn = page.getByRole('button', { name: 'Pause' });
    await pauseBtn.click();
    await expect(
      page.getByRole('button', { name: 'Play' }),
    ).toBeVisible();
    expect(await video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);

    await page.getByRole('button', { name: 'Play' }).click();
    await expect(
      page.getByRole('button', { name: 'Pause' }),
    ).toBeVisible();
    expect(await video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(false);

    // Volume & Mute controls
    const volumeSlider = page.getByRole('slider', { name: 'Volume' });
    await volumeSlider.fill('0.4');
    await expect
      .poll(async () => video.evaluate((el: HTMLVideoElement) => el.volume))
      .toBeCloseTo(0.4, 1);

    await page.getByRole('button', { name: 'Mute' }).click();
    await expect(page.getByRole('button', { name: 'Unmute' })).toBeVisible();
    expect(await video.evaluate((el: HTMLVideoElement) => el.muted)).toBe(true);

    await page.getByRole('button', { name: 'Unmute' }).click();
    await expect(page.getByRole('button', { name: 'Mute' })).toBeVisible();
    expect(await video.evaluate((el: HTMLVideoElement) => el.muted)).toBe(false);

    // Seek bar scrubbing on 12s VOD stream
    const seekSlider = page.getByRole('slider', { name: 'Seek timeline' });
    await expect(seekSlider).toBeEnabled({ timeout: 10_000 });
    await seekSlider.fill('6');
    await expect
      .poll(async () => video.evaluate((el: HTMLVideoElement) => el.currentTime), {
        timeout: 10_000,
      })
      .toBeGreaterThanOrEqual(5);

    // Captions start cleanly OFF matching CC selector (no desynced subtitles on screen)
    const captionsSelect = page.getByLabel('Captions');
    await expect(captionsSelect).toBeEnabled();
    await expect(captionsSelect).toHaveValue('-1');
    const showingTextTracksInitially = await video.evaluate((el: HTMLVideoElement) => {
      let showing = 0;
      for (let i = 0; i < el.textTracks.length; i += 1) {
        if (el.textTracks[i].mode === 'showing') showing += 1;
      }
      return showing;
    });
    expect(showingTextTracksInitially).toBe(0);

    // Captions switching (Off <-> English)
    const captionOptions = await captionsSelect.locator('option').allTextContents();
    expect(captionOptions.some((o) => o.includes('English'))).toBe(true);
    const englishCapOpt = captionOptions.find((o) => o.includes('English'))!;
    await captionsSelect.selectOption({ label: englishCapOpt });
    expect(await captionsSelect.inputValue()).not.toBe('-1');
    await captionsSelect.selectOption('-1');
    expect(await captionsSelect.inputValue()).toBe('-1');

    // Audio track switching (English <-> Hindi)
    const audioSelect = page.getByLabel('Audio track');
    await expect(audioSelect).toBeEnabled();
    const audioOptions = await audioSelect.locator('option').allTextContents();
    expect(audioOptions.some((o) => o.includes('English'))).toBe(true);
    expect(audioOptions.some((o) => o.includes('Hindi'))).toBe(true);
    const hindiOpt = audioOptions.find((o) => o.includes('Hindi'))!;
    const engAudioOpt = audioOptions.find((o) => o.includes('English'))!;
    await audioSelect.selectOption({ label: hindiOpt });
    const hindiVal = await audioSelect.inputValue();
    await audioSelect.selectOption({ label: engAudioOpt });
    expect(await audioSelect.inputValue()).not.toBe(hindiVal);

    // Theater mode toggle
    const theaterBtn = page.getByRole('button', { name: 'Toggle theater mode' });
    await theaterBtn.click();
    await expect(page.locator('.app-shell')).toHaveAttribute('data-theater', 'true');
    await expect(theaterBtn).toHaveAttribute('aria-pressed', 'true');

    // Picture-in-Picture invocation
    const pipBtn = page.getByRole('button', {
      name: 'Toggle Picture-in-Picture',
    });
    await expect(pipBtn).toBeEnabled();
    await pipBtn.click();
    const pipCalls = await page.evaluate(
      () => (window as unknown as { __pipCalls: number }).__pipCalls,
    );
    expect(pipCalls).toBeGreaterThanOrEqual(1);

    // Fullscreen invocation (wait for async requestFullscreen to settle, then exit cleanly)
    const fsBtn = page.getByRole('button', { name: 'Toggle fullscreen' });
    await fsBtn.click();
    const fsCalls = await page.evaluate(async () => {
      const w = window as unknown as {
        __fullscreenCalls: number;
        __fullscreenPromise?: Promise<void>;
      };
      await w.__fullscreenPromise;
      return w.__fullscreenCalls;
    });
    expect(fsCalls).toBeGreaterThanOrEqual(1);
    if (await page.evaluate(() => Boolean(document.fullscreenElement))) {
      await fsBtn.click();
      await expect
        .poll(async () => page.evaluate(() => Boolean(document.fullscreenElement)))
        .toBe(false);
    }

    // Keyboard shortcuts: k (play/pause), m (mute), t (theater), c (captions), ArrowRight (+10s)
    // First ensure focus is not inside a form control
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    await page.keyboard.press('k');
    await expect
      .poll(async () => video.evaluate((el: HTMLVideoElement) => el.paused))
      .toBe(true);
    await page.keyboard.press('k');
    await expect
      .poll(async () => video.evaluate((el: HTMLVideoElement) => el.paused))
      .toBe(false);

    await page.keyboard.press('m');
    expect(await video.evaluate((el: HTMLVideoElement) => el.muted)).toBe(true);
    await page.keyboard.press('m');
    expect(await video.evaluate((el: HTMLVideoElement) => el.muted)).toBe(false);

    await page.keyboard.press('t');
    await expect(page.locator('.app-shell')).toHaveAttribute('data-theater', 'false');

    await page.keyboard.press('c');
    expect(await captionsSelect.inputValue()).not.toBe('-1');
    await page.keyboard.press('c');
    expect(await captionsSelect.inputValue()).toBe('-1');

    // Seek near start then press ArrowRight (+10s)
    await seekSlider.fill('1');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('ArrowRight');
    await expect
      .poll(async () => video.evaluate((el: HTMLVideoElement) => el.currentTime))
      .toBeGreaterThanOrEqual(9);

    // Typing shortcut characters in search input must NOT trigger player shortcuts
    await page.evaluate(() => window.scrollTo(0, 0));
    const searchInput = page.getByRole('searchbox', { name: 'Search channels' });
    await searchInput.click();
    await searchInput.type('kmtc');
    expect(await video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(false);
    expect(await video.evaluate((el: HTMLVideoElement) => el.muted)).toBe(false);
    await expect(page.locator('.app-shell')).toHaveAttribute('data-theater', 'false');
    await searchInput.fill('');

    expect(pageErrors).toEqual([]);
  });

  test('displays explicit recovery overlay on 502/404 offline streams and recovers via Next Channel / Retry', async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await page.goto('/');

    // Import playlist with both working and failing streams
    await page.getByRole('button', { name: 'Import M3U' }).click();
    const dialog = page.locator('dialog[open]');
    await dialog
      .getByLabel('M3U / M3U8 Playlist URL')
      .fill(`${hlsServer.baseUrl}/test-playlist.m3u`);
    await dialog.getByRole('button', { name: 'Import Playlist URL' }).click();
    await expect(dialog).toBeHidden();

    // Select Offline Stream 404 first
    await page
      .locator('.channel-card-main', { hasText: 'Offline Stream 404' })
      .click();
    const alertOverlay = page.locator('.player-viewport [role="alert"]');
    await expect(alertOverlay).toBeVisible({ timeout: 15_000 });
    await expect(alertOverlay).toContainText('UPSTREAM_HTTP_ERROR');

    // Select Offline Stream 502 (upstream returns HTML instead of HLS)
    await page
      .locator('.channel-card-main', { hasText: 'Offline Stream 502' })
      .click();

    await expect(alertOverlay).toBeVisible({ timeout: 15_000 });
    await expect(alertOverlay).toContainText('Stream Unavailable');
    await expect(alertOverlay).toContainText('INVALID_STREAM_CONTENT');

    const retryBtn = alertOverlay.getByRole('button', { name: 'Retry Stream' });
    const nextBtn = alertOverlay.getByRole('button', { name: 'Next Channel' });
    await expect(retryBtn).toBeVisible();
    await expect(nextBtn).toBeVisible();

    // Clicking Retry Stream re-attempts without crashing
    await retryBtn.click();
    await expect(alertOverlay).toBeVisible({ timeout: 15_000 });

    // Recover using Next Channel (alphabetical order: Offline Stream 404 -> Offline Stream 502 -> Test Multi-Res 1080p)
    await nextBtn.click();
    await expect(alertOverlay).toBeHidden({ timeout: 15_000 });
    await expect(page.locator('.telemetry-channel-name')).toContainText(
      'Test Multi-Res 1080p',
    );

    expect(pageErrors).toEqual([]);
  });

  test('escalates stalled/empty-segment streams to Stream Unavailable recovery overlay instead of infinite buffering', async ({
    page,
  }) => {
    test.setTimeout(45_000);
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    // Intercept proxied requests for our synthetic stalled stream so the manifest
    // succeeds (200 OK) while every TS segment immediately fails (502), mirroring
    // broken Astra streams that trigger repeated FRAG_LOAD_ERROR with 0 buffered data.
    await page.route('**/api/proxy**', async (route) => {
      const reqUrl = new URL(route.request().url());
      const target = reqUrl.searchParams.get('url') ?? '';
      if (target === 'https://stalled-test.invalid/master.m3u8') {
        await route.fulfill({
          status: 200,
          contentType: 'application/vnd.apple.mpegurl',
          body: [
            '#EXTM3U',
            '#EXT-X-VERSION:3',
            '#EXT-X-TARGETDURATION:3',
            '#EXT-X-MEDIA-SEQUENCE:1',
            '#EXTINF:3.0,',
            'https://stalled-test.invalid/seg1.ts',
            '#EXTINF:3.0,',
            'https://stalled-test.invalid/seg2.ts',
          ].join('\n'),
        });
        return;
      }
      if (target.startsWith('https://stalled-test.invalid/seg')) {
        await route.fulfill({
          status: 502,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'UPSTREAM_HTTP_ERROR',
              message: 'Upstream returned truncated segment',
              upstreamStatus: 502,
            },
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto('/');

    await page.getByRole('button', { name: 'Import M3U' }).click();
    const dialog = page.locator('dialog[open]');
    await dialog.getByRole('button', { name: 'Paste M3U / Upload File' }).click();
    await dialog.getByLabel('Playlist Name (optional)').fill('Stalled Signal Check');
    await dialog
      .getByLabel('M3U Playlist Content')
      .fill(
        [
          '#EXTM3U',
          '#EXTINF:-1 tvg-country="United States" group-title="Kids",Stalled Broken Stream',
          'https://stalled-test.invalid/master.m3u8',
        ].join('\n'),
      );
    await dialog.getByRole('button', { name: 'Import M3U Content' }).click();
    await expect(dialog).toBeHidden();

    await page
      .locator('.channel-card-main', { hasText: 'Stalled Broken Stream' })
      .click();

    const alertOverlay = page.locator('.player-viewport [role="alert"]');
    await expect(alertOverlay).toBeVisible({ timeout: 25_000 });
    await expect(alertOverlay).toContainText('Stream Unavailable');
    await expect(alertOverlay).toContainText('STREAM_STALLED');
    await expect(alertOverlay.getByRole('button', { name: 'Retry Stream' })).toBeVisible();
    await expect(alertOverlay.getByRole('button', { name: 'Switch to Direct' })).toBeVisible();
    await expect(alertOverlay.getByRole('button', { name: 'Copy Stream URL' })).toBeVisible();
    await expect(alertOverlay.getByRole('button', { name: 'Next Channel' })).toBeVisible();

    expect(pageErrors).toEqual([]);
  });
});

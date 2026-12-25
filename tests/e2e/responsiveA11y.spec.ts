import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  startHlsTestServer,
  type HlsTestServer,
} from './fixtures/hlsTestServer.js';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'test-results', 'screenshots');

let hlsServer: HlsTestServer;

test.beforeAll(async () => {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  hlsServer = await startHlsTestServer();
});

test.afterAll(async () => {
  await hlsServer.close();
});

async function seedDeterministicTestStream(page: import('@playwright/test').Page) {
  await page.addInitScript(
    ({ streamUrl }) => {
      const playlistId = 'pl_e2e_a11y';
      const rawContent = [
        '#EXTM3U',
        '#EXTINF:-1 tvg-country="India" tvg-language="Hindi" group-title="Public",DD Signal Desk Test (1080p)',
        streamUrl,
      ].join('\n');

      localStorage.setItem(
        'freetv.v1.playlists',
        JSON.stringify([
          {
            id: playlistId,
            name: 'Signal Desk Fixture',
            sourceKind: 'text',
            rawContent,
            channelCount: 1,
            updatedAt: new Date().toISOString(),
          },
        ]),
      );

      // Compute deterministic hash matching src/shared/m3uParser.ts or select via UI
    },
    { streamUrl: `${hlsServer.baseUrl}/master.m3u8` },
  );
}

test.describe('Responsive Layout, Accessibility & Visual Craft E2E', () => {
  test('passes desktop (1440x900), tablet (768x1024), and mobile (390x844) layout, landmark, a11y, keyboard nav, and screenshot checks', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: Error[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err);
    });

    await seedDeterministicTestStream(page);

    // Prevent external third-party logo CDN requests from producing noisy 404/403 console errors
    // in offline/headless environments while letting all local /api/* & fixture requests run untouched.
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/i, async (route) => {
      const type = route.request().resourceType();
      if (type === 'image') {
        // Serve a tiny 1x1 transparent PNG cleanly so <img> emits zero network console errors
        const transparentPng = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
          'base64',
        );
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: transparentPng,
        });
        return;
      }
      await route.continue();
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Select our deterministic local 1080p stream so the player shows live video frames
    const scopeNav = page.getByRole('navigation', { name: 'Channel collections' });
    const importedTab = scopeNav.getByRole('button', { name: /Imported/i });
    await importedTab.click();
    const testChannel = page.locator('.channel-card-main', {
      hasText: 'DD Signal Desk Test',
    });
    await expect(testChannel).toBeVisible();
    await testChannel.click();

    await expect
      .poll(
        async () =>
          page
            .locator('video.player-video')
            .evaluate((v: HTMLVideoElement) => v.readyState >= 2 && v.videoHeight > 0),
        { timeout: 15_000 },
      )
      .toBe(true);

    // Return to All tab so full catalog guide is visible in screenshots
    await scopeNav.getByRole('button', { name: /^All\s/i }).click();
    await expect(
      page.locator('.channel-card-main', { hasText: 'DD National' }).first(),
    ).toBeVisible();

    // Verify 1x1 transparent PNG logos are rejected so monograms remain crisp and visible
    const loadedTinyLogos = await page
      .locator('.channel-logo-img[data-loaded="true"]')
      .count();
    expect(loadedTinyLogos).toBe(0);

    // Verify semantic landmarks
    await expect(page.locator('header.header-bar')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Channel collections' })).toBeVisible();
    await expect(page.locator('main#main-stage')).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Channel guide' })).toBeVisible();

    // Verify accessible names on key interactive controls
    for (const label of [
      'Video quality',
      'Captions',
      'Audio track',
      'Toggle theater mode',
      'Toggle Picture-in-Picture',
      'Toggle fullscreen',
      'Volume',
      'Seek timeline',
    ]) {
      await expect(page.getByLabel(label)).toBeVisible();
    }

    // Verify Tab keyboard navigation advances focus cleanly across header controls
    await page.locator('h1.brand-title').click();
    await page.keyboard.press('Tab');
    const firstFocusedTag = await page.evaluate(
      () => document.activeElement?.tagName ?? '',
    );
    expect(['BUTTON', 'A', 'INPUT']).toContain(firstFocusedTag);

    // Desktop (1440x900) overflow check & screenshot
    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(desktopOverflow).toBe(true);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'desktop-1440x900.png'),
      fullPage: false,
    });

    // Desktop Theater Mode screenshot
    await page.getByRole('button', { name: 'Toggle theater mode' }).click();
    await expect(page.locator('.app-shell')).toHaveAttribute('data-theater', 'true');
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'desktop-theater-1440x900.png'),
      fullPage: false,
    });
    await page.getByRole('button', { name: 'Toggle theater mode' }).click();

    // Tablet (768x1024) overflow check & screenshot
    await page.setViewportSize({ width: 768, height: 1024 });
    const tabletOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(tabletOverflow).toBe(true);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'tablet-768x1024.png'),
      fullPage: false,
    });

    // Mobile (390x844) overflow check & screenshot
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(mobileOverflow).toBe(true);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'mobile-390x844.png'),
      fullPage: false,
    });

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});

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

test.describe('Catalog Browsing, Filtering, Favorites & Playlist Persistence E2E', () => {
  test('loads Indian Free Dish & international channels, filters by search/facets, persists favorites and custom playlists across reloads', async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await page.goto('/');

    const scopeNav = page.getByRole('navigation', { name: 'Channel collections' });

    // Wait for catalog to load Indian Free Dish & International channels
    await expect(
      page.locator('.channel-card-main', { hasText: 'DD National' }).first(),
    ).toBeVisible({ timeout: 15_000 });

    // Verify progressive guide batching keeps initial DOM lightweight (<= 80 rows)
    const initialRenderedCards = await page.locator('.channel-card-main').count();
    expect(initialRenderedCards).toBeGreaterThan(0);
    expect(initialRenderedCards).toBeLessThanOrEqual(80);
    const showMoreBtn = page.getByRole('button', { name: /Show more/i });
    if (await showMoreBtn.isVisible()) {
      await showMoreBtn.click();
      await expect
        .poll(() => page.locator('.channel-card-main').count())
        .toBeGreaterThan(initialRenderedCards);
    }

    // Verify Indian Free Dish tab
    await scopeNav.getByRole('button', { name: /Indian Free Dish/i }).click();
    await expect(
      page.locator('.channel-card-main', { hasText: 'Sansad TV' }).first(),
    ).toBeVisible();

    // Verify International tab (DW English may sit past the first 80 alphabetical batch)
    await scopeNav.getByRole('button', { name: /International/i }).click();
    await expect(
      page.locator('.channel-card-main', { hasText: 'DD National' }),
    ).toHaveCount(0);
    const searchInput = page.getByRole('searchbox', { name: 'Search channels' });
    await searchInput.fill('DW English');
    await expect(
      page.locator('.channel-card-main', { hasText: 'DW English' }).first(),
    ).toBeVisible();
    await searchInput.fill('');

    // Switch back to All and test `/` shortcut, Enter-to-play, Escape-to-clear, and facets
    await scopeNav.getByRole('button', { name: /^All\s/i }).click();

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('/');
    await expect(searchInput).toBeFocused();
    await expect(searchInput).toHaveValue('');
    await searchInput.fill('France 24 English');
    await expect(page.locator('.channel-card-main').first()).toContainText(
      'France 24 English',
    );
    await searchInput.press('Enter');
    await expect(page.locator('.telemetry-channel-name')).toContainText(
      'France 24 English',
    );
    await searchInput.press('Escape');
    await expect(searchInput).toHaveValue('');

    await page.getByLabel('Country', { exact: true }).selectOption('India');
    await page.getByLabel('Language', { exact: true }).selectOption('Tamil');
    await page.getByLabel('Category', { exact: true }).selectOption('Regional');
    await expect(
      page.locator('.channel-card-main', { hasText: /DD (Podhigai|Tamil)/i }).first(),
    ).toBeVisible();
    await expect(
      page.locator('.channel-card-main', { hasText: 'DW English' }),
    ).toHaveCount(0);

    await page.getByRole('button', { name: 'Reset Filters' }).click();

    // Toggle favorite on first DD News channel and verify persistence across reload
    const favBtn = page
      .getByRole('button', { name: /^Add DD News.*to favorites$/i })
      .first();
    const favLabel = await favBtn.getAttribute('aria-label');
    const favChannelName = favLabel!
      .replace(/^Add /, '')
      .replace(/ to favorites$/, '');
    await favBtn.click();
    await expect(
      page
        .getByRole('button', {
          name: `Remove ${favChannelName} from favorites`,
        })
        .first(),
    ).toBeVisible();

    // Import custom M3U via raw text
    await page.getByRole('button', { name: 'Import M3U' }).click();
    let dialog = page.locator('dialog[open]');
    await dialog.getByRole('button', { name: 'Paste M3U / Upload File' }).click();
    await dialog.getByLabel('Playlist Name (optional)').fill('Local Text Pack');
    await dialog
      .getByLabel('M3U Playlist Content')
      .fill(
        [
          '#EXTM3U',
          '#EXTINF:-1 tvg-country="India" tvg-language="Hindi" group-title="Test",Text Imported Channel',
          `${hlsServer.baseUrl}/master.m3u8`,
        ].join('\n'),
      );
    await dialog.getByRole('button', { name: 'Import M3U Content' }).click();
    await expect(dialog).toBeHidden();
    await expect(
      page.locator('.channel-card-main', { hasText: 'Text Imported Channel' }),
    ).toBeVisible();

    // Import second playlist via remote URL
    await page.getByRole('button', { name: 'Import M3U' }).click();
    dialog = page.locator('dialog[open]');
    await dialog.getByRole('button', { name: 'Import from URL' }).click();
    await dialog.getByLabel('Playlist Name (optional)').fill('Remote Test Pack');
    await dialog
      .getByLabel('M3U / M3U8 Playlist URL')
      .fill(`${hlsServer.baseUrl}/remote-playlist.m3u8`);
    await dialog.getByRole('button', { name: 'Import Playlist URL' }).click();
    await expect(dialog).toBeHidden();

    await expect(
      page.locator('.channel-card-main', {
        hasText: 'Remote Imported Tamil HD',
      }),
    ).toBeVisible();

    // Reload page and confirm both Favorites and Imported Playlists persist
    await page.reload();

    await scopeNav.getByRole('button', { name: /Favorites/i }).click();
    await expect(
      page.locator('.channel-card-main', { hasText: favChannelName }).first(),
    ).toBeVisible();

    await scopeNav.getByRole('button', { name: /Imported/i }).click();
    await expect(
      page.locator('.channel-card-main', { hasText: 'Text Imported Channel' }),
    ).toBeVisible();
    await expect(
      page.locator('.channel-card-main', {
        hasText: 'Remote Imported Tamil HD',
      }),
    ).toBeVisible();

    // Edit (rename & update content) Local Text Pack, then Remove Remote Test Pack
    await page.getByRole('button', { name: 'Import M3U' }).click();
    dialog = page.locator('dialog[open]');
    await dialog.getByRole('button', { name: 'Edit Local Text Pack' }).click();
    await dialog.getByLabel('Playlist Name', { exact: true }).fill('Renamed Text Pack');
    await dialog
      .getByLabel('M3U Content', { exact: true })
      .fill(
        [
          '#EXTM3U',
          '#EXTINF:-1 tvg-country="India" tvg-language="Hindi" group-title="Test",Updated Text Channel',
          `${hlsServer.baseUrl}/master.m3u8`,
        ].join('\n'),
      );
    await dialog.getByRole('button', { name: 'Save Changes' }).click();
    await expect(dialog).toContainText('Renamed Text Pack');

    await dialog.getByRole('button', { name: 'Remove Remote Test Pack' }).click();
    await expect(dialog).not.toContainText('Remote Test Pack');

    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toBeHidden();

    await expect(
      page.locator('.channel-card-main', { hasText: 'Updated Text Channel' }),
    ).toBeVisible();
    await expect(
      page.locator('.channel-card-main', {
        hasText: 'Remote Imported Tamil HD',
      }),
    ).toHaveCount(0);

    // Reload once more to verify update & removal persisted
    await page.reload();
    await scopeNav.getByRole('button', { name: /Imported/i }).click();
    await expect(
      page.locator('.channel-card-main', { hasText: 'Updated Text Channel' }),
    ).toBeVisible();
    await expect(
      page.locator('.channel-card-main', {
        hasText: 'Remote Imported Tamil HD',
      }),
    ).toHaveCount(0);

    expect(pageErrors).toEqual([]);
  });

  test('shows real-time related channel recommendations while searching and tunes on click', async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await page.goto('/');
    await expect(
      page.locator('.channel-card-main', { hasText: 'DD National' }).first(),
    ).toBeVisible({ timeout: 15_000 });

    const searchInput = page.getByRole('searchbox', { name: 'Search channels' });
    const recsSection = page.getByRole('region', { name: 'Recommended channels' });

    // Hidden when search is empty
    await expect(recsSection).toHaveCount(0);

    // Appears in real time when searching a specific channel
    await searchInput.fill('France 24 English');
    // Dismiss the header search popover to inspect and interact with the sidebar region directly
    await page.locator('h1.brand-title').click();
    await expect(page.locator('.channel-card-main').first()).toContainText(
      'France 24 English',
    );
    await expect(recsSection).toBeVisible();
    await expect(recsSection.locator('.channel-card-main').first()).toBeVisible();

    // Recommendations never duplicate the exact match
    await expect(
      recsSection.locator('.channel-card-main', { hasText: /^France 24 English/i }),
    ).toHaveCount(0);

    // Clicking a recommended channel switches playback to it
    const firstRecName = (
      await recsSection.locator('.channel-name').first().textContent()
    )?.trim();
    expect(firstRecName).toBeTruthy();
    await recsSection.locator('.channel-card-main').first().click();
    await expect(page.locator('.telemetry-channel-name')).toContainText(
      firstRecName!,
    );

    // Typo query with zero exact matches still shows real-time recommendations
    await searchInput.fill('DD Nwes');
    await expect(recsSection).toBeVisible();
    await expect(
      recsSection.locator('.channel-card-main', { hasText: 'DD News' }).first(),
    ).toBeVisible();

    // Clearing search hides recommendations again
    await searchInput.press('Escape');
    await expect(searchInput).toHaveValue('');
    await expect(recsSection).toHaveCount(0);

    expect(pageErrors).toEqual([]);
  });

  test('shows header search bar recommendation dropdown with typo recovery, quick-favorite, and click-to-play', async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await page.goto('/');
    await expect(
      page.locator('.channel-card-main', { hasText: 'DD National' }).first(),
    ).toBeVisible({ timeout: 15_000 });

    const searchInput = page.getByRole('searchbox', { name: 'Search channels' });
    const popover = page.getByRole('listbox', { name: 'Search suggestions' });

    await expect(popover).toHaveCount(0);

    // Exact channel search displays both direct matches and Related suggestions
    await searchInput.fill('France 24 English');
    await expect(popover).toBeVisible();
    await expect(popover).toContainText('France 24 English');
    await expect(popover.locator('.suggestion-badge-related').first()).toBeVisible();

    // Star a suggestion directly inside the popover and confirm Favorites tab updates
    const starBtn = popover
      .getByRole('button', { name: /Add France 24 English to favorites/i })
      .first();
    await starBtn.click();
    const scopeNav = page.getByRole('navigation', { name: 'Channel collections' });
    await expect(scopeNav.getByRole('button', { name: /Favorites\s*1/i })).toBeVisible();

    // Clicking a Related recommendation tunes that channel and closes the popover
    const relatedOption = popover
      .locator('.search-suggestion-item[data-kind="related"] .search-suggestion-main')
      .first();
    const relatedName = (
      await relatedOption.locator('.suggestion-name').textContent()
    )?.trim();
    expect(relatedName).toBeTruthy();
    await relatedOption.click();
    await expect(page.locator('.telemetry-channel-name')).toContainText(relatedName!);
    await expect(popover).toHaveCount(0);

    // Typo query surfaces DD News inside the header search popover
    await searchInput.fill('DD Nwes');
    await expect(popover).toBeVisible();
    await expect(popover).toContainText('DD News');

    // Escape clears query and hides popover
    await searchInput.press('Escape');
    await expect(searchInput).toHaveValue('');
    await expect(popover).toHaveCount(0);

    // Pin favorites toggle moves the starred channel to the top of the guide
    const pinBtn = page.getByRole('button', { name: 'Pin favorites first' });
    await expect(pinBtn).toBeVisible();
    await pinBtn.click();
    await expect(pinBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.channel-card-main').first()).toContainText(
      'France 24 English',
    );

    // S shortcut toggles favorite on active channel
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const activeName = (
      await page.locator('.telemetry-channel-name').textContent()
    )?.trim();
    await page.keyboard.press('s');
    await expect(
      page.getByRole('button', {
        name: `Remove ${activeName} from favorites`,
      }).first(),
    ).toBeVisible();

    expect(pageErrors).toEqual([]);
  });
});

import { expect, test } from '@playwright/test';

test.describe('Search Input Clear Button Polish', () => {
  test('preserves searchbox role, suppresses native webkit/ms clear button, and exposes a single clear control', async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await page.goto('/');

    const searchInput = page.getByRole('searchbox', { name: 'Search channels' });
    await expect(searchInput).toBeVisible({ timeout: 15_000 });
    await expect(searchInput).toHaveAttribute('type', 'search');

    // Clear button should not be rendered while search query is empty
    const clearBtn = page.getByRole('button', { name: 'Clear search' });
    await expect(clearBtn).toHaveCount(0);

    // Type a query and verify exactly one visible clear button exists
    await searchInput.fill('DD National');
    await expect(clearBtn).toHaveCount(1);
    await expect(clearBtn).toBeVisible();

    const searchFieldButtonCount = await page
      .locator('.search-field button')
      .count();
    expect(searchFieldButtonCount).toBe(1);

    // Verify native Chromium/WebView2 & Edge/MS cancel button suppression CSS rules are loaded
    const cssomCheck = await page.evaluate(() => {
      const collectStyleRules = (ruleList: CSSRuleList): CSSStyleRule[] => {
        const out: CSSStyleRule[] = [];
        for (const rule of Array.from(ruleList)) {
          if (rule instanceof CSSStyleRule) {
            out.push(rule);
          } else if ('cssRules' in rule) {
            try {
              out.push(...collectStyleRules((rule as CSSGroupingRule).cssRules));
            } catch {
              // Ignore inaccessible grouping rules
            }
          }
        }
        return out;
      };

      const styleRules: CSSStyleRule[] = [];
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          styleRules.push(...collectStyleRules(sheet.cssRules));
        } catch {
          // Ignore cross-origin stylesheets (e.g., Google Fonts)
        }
      }

      const webkitCancelRule = styleRules.find((r) =>
        r.selectorText.includes('.search-input::-webkit-search-cancel-button'),
      );
      const msClearRule = styleRules.find((r) =>
        r.selectorText.includes('.search-input::-ms-clear'),
      );
      const localStylesheetHrefs = Array.from(
        document.querySelectorAll('link[rel="stylesheet"]'),
      )
        .map((el) => (el as HTMLLinkElement).href)
        .filter((href) => href.startsWith(window.location.origin));
      const inlineCss = Array.from(document.querySelectorAll('style'))
        .map((el) => el.textContent ?? '')
        .join('\n');

      return {
        hasWebkitCancelRule: Boolean(webkitCancelRule),
        webkitDisplay: webkitCancelRule?.style.display ?? '',
        webkitAppearance:
          webkitCancelRule?.style.getPropertyValue('appearance') ||
          webkitCancelRule?.style.getPropertyValue('-webkit-appearance') ||
          '',
        msClearCssomDisplay: msClearRule?.style.display ?? null,
        localStylesheetHrefs,
        inlineCss,
      };
    });

    expect(cssomCheck.hasWebkitCancelRule).toBe(true);
    expect(cssomCheck.webkitDisplay).toBe('none');
    expect(cssomCheck.webkitAppearance).toBe('none');

    // Blink drops unrecognized `::-ms-clear` selectors from CSSOM `document.styleSheets`,
    // so verify either via CSSOM (if parsed) or in the loaded same-origin stylesheet source.
    if (cssomCheck.msClearCssomDisplay !== null) {
      expect(cssomCheck.msClearCssomDisplay).toBe('none');
    } else {
      const stylesheetTexts = [cssomCheck.inlineCss];
      for (const href of cssomCheck.localStylesheetHrefs) {
        const res = await page.request.get(href);
        expect(res.ok()).toBe(true);
        stylesheetTexts.push(await res.text());
      }
      const combinedCss = stylesheetTexts.join('\n');
      expect(combinedCss).toMatch(
        /\.search-input::-ms-clear[^{]*\{[^}]*display:\s*none/i,
      );
    }

    // Clicking the custom clear button clears the query and hides the clear button
    await clearBtn.click();
    await expect(searchInput).toHaveValue('');
    await expect(clearBtn).toHaveCount(0);

    expect(pageErrors).toEqual([]);
  });
});

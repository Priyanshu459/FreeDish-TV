import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChannelCard } from '../../src/client/components/ChannelCard.js';
import { FilterToolbar } from '../../src/client/components/FilterToolbar.js';
import {
  extractFacets,
  filterChannels,
  sortChannelsForDisplay,
} from '../../src/shared/catalogFilter.js';
import { normalizeHttpUrl, parseM3U } from '../../src/shared/m3uParser.js';
import type { Channel } from '../../src/shared/types.js';

describe('Challenger M3U Parser & Catalog Filter Boundary/Fuzz Probes', () => {
  it('handles empty string, whitespace-only, and BOM-only inputs cleanly', () => {
    for (const input of ['', '   \r\n\t  ', '\uFEFF', '\uFEFF   \n\r\n']) {
      const res = parseM3U(input, { sourceType: 'imported' });
      expect(res.channels).toEqual([]);
      expect(res.stats).toEqual({
        totalEntries: 0,
        parsedCount: 0,
        skippedInvalid: 0,
        duplicatesRemoved: 0,
      });
    }
  });

  it('parses 10,000-line M3U playlists rapidly without quadratic slowdown', () => {
    const lines: string[] = ['#EXTM3U'];
    for (let i = 0; i < 5000; i += 1) {
      lines.push(
        `#EXTINF:-1 tvg-id="Ch${i}.in@HD" tvg-logo="https://cdn.example.com/logo/${i}.png" group-title="News;Public" tvg-country="India" tvg-language="Hindi",Channel ${i} (1080p)`,
      );
      lines.push(`https://stream.example.com/live/ch-${i}/master.m3u8`);
    }
    const payload = lines.join('\n');
    expect(lines.length).toBe(10_001);

    const startedAt = performance.now();
    const result = parseM3U(payload, { sourceType: 'imported' });
    const elapsedMs = performance.now() - startedAt;

    expect(result.channels).toHaveLength(5000);
    expect(result.stats.parsedCount).toBe(5000);
    expect(elapsedMs).toBeLessThan(1500);
  });

  it('resists ReDoS on pathological long lines, unclosed quotes, and heavy backslashes', () => {
    const longFiller = 'a\\'.repeat(20_000);
    const pathological = [
      '#EXTM3U',
      `#EXTINF:-1 tvg-name="${longFiller} unclosed,Channel Long`,
      'https://example.com/long-unclosed.m3u8',
      `#EXTINF:-1 tvg-name="Safe \\"Quoted\\", Title" group-title="A;B",Real \\"Channel\\" (720p)`,
      'https://example.com/escaped.m3u8',
      `#EXTINF:-1,${'X'.repeat(50_000)}`,
      `https://example.com/${'path/'.repeat(500)}stream.m3u8`,
    ].join('\n');

    const startedAt = performance.now();
    const result = parseM3U(pathological, { sourceType: 'imported' });
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(1000);
    expect(result.channels).toHaveLength(3);
    expect(result.channels[0].url).toBe('https://example.com/long-unclosed.m3u8');
    expect(result.channels[1].name).toBe('Real \\"Channel\\"');
    expect(result.channels[1].qualityBadge).toBe('720p');
    expect(result.channels[2].name).toHaveLength(50_000);
  });

  it('handles #EXT-X-MEDIA, #EXTINF decimal durations, missing commas, and multi-comma titles', () => {
    const m3u = [
      '#EXTM3U',
      '#EXT-X-VERSION:6',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Hindi",URI="audio/hi.m3u8"',
      '#EXTINF:12.345 ,  News, Sports, & Weather  ',
      'https://cdn.example.com/multi.m3u8',
      '#EXTINF:-1',
      'https://cdn.example.com/nocomma.m3u8',
    ].join('\n');

    const result = parseM3U(m3u, { sourceType: 'international' });
    expect(result.channels).toHaveLength(2);
    expect(result.channels[0].name).toBe('News, Sports, & Weather');
    expect(result.channels[1].name).toBe('cdn.example.com — nocomma');
  });

  it('deduplicates URLs with mixed uppercase schemes, uppercase hosts, and default ports', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1,First Stream',
      'HTTP://CDN.EXAMPLE.COM:80/live/stream.m3u8?token=abc',
      '#EXTINF:-1 tvg-logo="https://img.example.com/logo.png" group-title="Documentary",First Stream Duplicate',
      'http://cdn.example.com/live/stream.m3u8?token=abc',
      '#EXTINF:-1,IPv6 Stream',
      'HTTPS://[2001:DB8::1]:443/live.m3u8',
      '#EXTINF:-1,IPv6 Duplicate',
      'https://[2001:db8::1]/live.m3u8',
    ].join('\n');

    const result = parseM3U(m3u, { sourceType: 'international' });
    expect(result.channels).toHaveLength(2);
    expect(result.stats.duplicatesRemoved).toBe(2);
    expect(result.channels[0].logo).toBe('https://img.example.com/logo.png');
    expect(result.channels[0].categories).toEqual(['Documentary']);
  });

  it('neutralizes XSS payloads in channel names, attributes, logos, and referrers during parsing & React rendering', () => {
    const xssName = '<script>alert(1)</script><img src=x onerror="window.__xss=1">';
    const xssCat = '"><svg onload=alert(1)>';
    const xssCountry = '<b onmouseover=alert(1)>India</b>';
    const xssLang = '<iframe src="javascript:alert(1)">';

    const m3u = [
      '#EXTM3U',
      `#EXTINF:-1 tvg-logo="javascript:alert(1)" http-referrer="javascript:alert(2)" group-title="${xssCat.replace(/"/g, '\\"')}" tvg-country="${xssCountry}" tvg-language="${xssLang.replace(/"/g, '\\"')}",${xssName}`,
      'https://safe.example.com/live.m3u8',
    ].join('\n');

    const parsed = parseM3U(m3u, { sourceType: 'imported' });
    expect(parsed.channels).toHaveLength(1);
    const ch = parsed.channels[0];
    expect(ch.logo).toBeUndefined();
    expect(ch.httpReferrer).toBeUndefined();
    expect(normalizeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeHttpUrl('data:text/html,<script>alert(1)</script>')).toBeNull();

    const cardHtml = renderToStaticMarkup(
      createElement(ChannelCard, {
        channel: ch,
        isActive: true,
        isFavorite: false,
        onSelect: () => {},
        onToggleFavorite: () => {},
      }),
    );

    expect(cardHtml).not.toContain('<script>');
    expect(cardHtml).not.toContain('<img ');
    expect(cardHtml).not.toContain('<svg onload');
    expect(cardHtml).not.toContain('<iframe ');
    expect(cardHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(cardHtml).toContain('&lt;iframe src=&quot;javascript:alert(1)&quot;&gt;');

    const facets = extractFacets([ch]);
    const toolbarHtml = renderToStaticMarkup(
      createElement(FilterToolbar, {
        filter: {
          query: xssName,
          scope: 'all',
          category: 'ALL',
          country: 'ALL',
          language: 'ALL',
        },
        facets,
        totalShown: 1,
        onChange: () => {},
        onReset: () => {},
      }),
    );
    expect(toolbarHtml).not.toContain('<svg onload');
    expect(toolbarHtml).not.toContain('<iframe');
  });

  it('handles catalogFilter and sortChannelsForDisplay edge cases (empty dataset, regex chars in query, ties)', () => {
    const emptyFavs = new Set<string>();
    expect(
      filterChannels(
        [],
        {
          query: 'dd',
          scope: 'all',
          category: 'ALL',
          country: 'ALL',
          language: 'ALL',
        },
        emptyFavs,
      ),
    ).toEqual([]);
    expect(extractFacets([])).toEqual({
      categories: [],
      countries: [],
      languages: [],
    });

    const sample: Channel[] = [
      {
        id: 'imported_2',
        name: 'Channel [HD] (Test)*?',
        rawName: 'Channel [HD] (Test)*?',
        url: 'https://example.com/2.m3u8',
        categories: ['News'],
        country: 'India',
        language: 'Hindi',
        sourceType: 'imported',
      },
      {
        id: 'imported_1',
        name: 'Channel [HD] (Test)*?',
        rawName: 'Channel [HD] (Test)*?',
        url: 'https://example.com/1.m3u8',
        categories: ['News'],
        country: 'India',
        language: 'Hindi',
        sourceType: 'imported',
      },
    ];

    const matched = filterChannels(
      sample,
      {
        query: '  [hd] (test)*?  ',
        scope: 'imported',
        category: 'News',
        country: 'India',
        language: 'Hindi',
      },
      emptyFavs,
    );
    expect(matched).toHaveLength(2);

    const sorted = sortChannelsForDisplay(matched, emptyFavs);
    expect(sorted.map((c) => c.id)).toEqual(['imported_1', 'imported_2']);
  });
});

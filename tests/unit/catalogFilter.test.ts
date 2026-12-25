import { describe, expect, it } from 'vitest';
import { getFallbackChannels } from '../../src/server/data/fallbackCatalog.js';
import {
  extractFacets,
  filterChannels,
  getRecommendedChannelsForSearch,
  rankChannelsForQuery,
  sortChannelsForDisplay,
} from '../../src/shared/catalogFilter.js';
import type { CatalogFilterState, Channel } from '../../src/shared/types.js';

const SAMPLE_CHANNELS: Channel[] = [
  {
    id: 'freedish_ddnews',
    name: 'DD News',
    rawName: 'DD News (1080p)',
    url: 'https://example.in/ddnews.m3u8',
    tvgId: 'DDNews.in@HD',
    categories: ['News', 'Public'],
    country: 'India',
    language: 'Hindi',
    qualityBadge: '1080p',
    sourceType: 'freedish',
    isFreeDishHighlight: true,
  },
  {
    id: 'freedish_ddnational',
    name: 'DD National',
    rawName: 'DD National (1080p)',
    url: 'https://example.in/ddnational.m3u8',
    tvgId: 'DDNational.in@HD',
    categories: ['General', 'Public'],
    country: 'India',
    language: 'Hindi',
    qualityBadge: '1080p',
    sourceType: 'freedish',
    isFreeDishHighlight: true,
  },
  {
    id: 'freedish_ddpodhigai',
    name: 'DD Podhigai',
    rawName: 'DD Podhigai',
    url: 'https://example.in/ddpodhigai.m3u8',
    tvgId: 'DDPodhigai.in@SD',
    categories: ['Regional'],
    country: 'India',
    language: 'Tamil',
    sourceType: 'freedish',
    isFreeDishHighlight: true,
  },
  {
    id: 'freedish_9xm',
    name: '9XM',
    rawName: '9XM',
    url: 'https://example.in/9xm.m3u8',
    categories: ['Music'],
    country: 'India',
    language: 'Hindi',
    sourceType: 'freedish',
    isFreeDishHighlight: false,
  },
  {
    id: 'international_dw',
    name: 'DW English',
    rawName: 'DW English (1080p)',
    url: 'https://example.de/dw.m3u8',
    tvgId: 'DWEnglish.de@HD',
    categories: ['News', 'Documentary'],
    country: 'Germany',
    language: 'English',
    qualityBadge: '1080p',
    sourceType: 'international',
  },
  {
    id: 'imported_custom',
    name: 'Custom Studio Feed',
    rawName: 'Custom Studio Feed (720p)',
    url: 'https://custom.tv/studio.m3u8',
    categories: ['Culture'],
    country: 'United Kingdom',
    language: 'English',
    sourceType: 'imported',
    playlistId: 'pl-1',
  },
];

const DEFAULT_FILTER: CatalogFilterState = {
  query: '',
  scope: 'all',
  category: 'ALL',
  country: 'ALL',
  language: 'ALL',
};

describe('filterChannels', () => {
  it('handles empty and partial datasets safely', () => {
    const favs = new Set<string>(['missing_id']);
    expect(filterChannels([], DEFAULT_FILTER, favs)).toEqual([]);

    const partial = SAMPLE_CHANNELS.slice(0, 1);
    expect(filterChannels(partial, DEFAULT_FILTER, favs)).toHaveLength(1);
    expect(
      filterChannels(partial, { ...DEFAULT_FILTER, scope: 'favorites' }, favs),
    ).toEqual([]);
  });

  it.each([
    { scope: 'all' as const, expectedIds: ['freedish_ddnews', 'freedish_ddnational', 'freedish_ddpodhigai', 'freedish_9xm', 'international_dw', 'imported_custom'] },
    { scope: 'freedish' as const, expectedIds: ['freedish_ddnews', 'freedish_ddnational', 'freedish_ddpodhigai', 'freedish_9xm'] },
    { scope: 'international' as const, expectedIds: ['international_dw'] },
    { scope: 'favorites' as const, expectedIds: ['freedish_ddnational', 'international_dw'] },
    { scope: 'imported' as const, expectedIds: ['imported_custom'] },
  ])('filters accurately for scope=$scope', ({ scope, expectedIds }) => {
    const favs = new Set(['freedish_ddnational', 'international_dw']);
    const result = filterChannels(
      SAMPLE_CHANNELS,
      { ...DEFAULT_FILTER, scope },
      favs,
    );
    expect(result.map((c) => c.id)).toEqual(expectedIds);
  });

  it('combines search query across name/category/country/language/tvgId with multi-facet filters', () => {
    const favs = new Set<string>();

    expect(
      filterChannels(
        SAMPLE_CHANNELS,
        {
          ...DEFAULT_FILTER,
          query: '  germany  ',
          category: 'News',
          country: 'Germany',
          language: 'English',
        },
        favs,
      ).map((c) => c.id),
    ).toEqual(['international_dw']);

    expect(
      filterChannels(
        SAMPLE_CHANNELS,
        {
          ...DEFAULT_FILTER,
          query: 'ddpodhigai.in@sd',
        },
        favs,
      ).map((c) => c.id),
    ).toEqual(['freedish_ddpodhigai']);

    expect(
      filterChannels(
        SAMPLE_CHANNELS,
        {
          ...DEFAULT_FILTER,
          scope: 'freedish',
          category: 'News',
          language: 'Tamil',
        },
        favs,
      ),
    ).toEqual([]);
  });
});

describe('extractFacets', () => {
  it('returns empty arrays for empty catalog and sorted unique facets for multi-channel catalog', () => {
    expect(extractFacets([])).toEqual({
      categories: [],
      countries: [],
      languages: [],
    });

    expect(extractFacets(SAMPLE_CHANNELS)).toEqual({
      categories: ['Culture', 'Documentary', 'General', 'Music', 'News', 'Public', 'Regional'],
      countries: ['Germany', 'India', 'United Kingdom'],
      languages: ['English', 'Hindi', 'Tamil'],
    });
  });

  it('excludes Pakistan from fallback catalog country facets and includes working Disney Channel', () => {
    const { freedish, international } = getFallbackChannels();
    const allFallback = [...freedish, ...international];
    const facets = extractFacets(allFallback);

    expect(facets.countries).not.toContain('Pakistan');
    expect(facets.countries).toContain('India');
    expect(
      international.some(
        (ch) =>
          ch.name.includes('Disney Channel') &&
          ch.url === 'http://edge02.cdn.omxx.net/live/en/us/unit/disney_channel/index.m3u8',
      ),
    ).toBe(true);
  });
});

describe('sortChannelsForDisplay', () => {
  it('boosts flagship FreeDish highlights in canonical order, then sorts remaining channels alphabetically', () => {
    const favs = new Set<string>();
    const sorted = sortChannelsForDisplay(
      [
        SAMPLE_CHANNELS[3], // 9XM
        SAMPLE_CHANNELS[4], // DW English
        SAMPLE_CHANNELS[2], // DD Podhigai (highlight, non-flagship)
        SAMPLE_CHANNELS[0], // DD News (flagship #2)
        SAMPLE_CHANNELS[1], // DD National (flagship #1)
        SAMPLE_CHANNELS[5], // Custom Studio Feed
      ],
      favs,
    );

    expect(sorted.map((c) => c.name)).toEqual([
      'DD National',
      'DD News',
      'DD Podhigai',
      '9XM',
      'Custom Studio Feed',
      'DW English',
    ]);
  });

  it('pins favorited channels ahead of non-favorites when pinFavorites is enabled while keeping existing default order', () => {
    const favs = new Set<string>(['international_dw', 'freedish_9xm']);
    const unpinned = sortChannelsForDisplay(SAMPLE_CHANNELS, favs);
    expect(unpinned[0]?.id).toBe('freedish_ddnational');

    const pinned = sortChannelsForDisplay(SAMPLE_CHANNELS, favs, {
      pinFavorites: true,
    });
    expect(pinned.slice(0, 2).map((c) => c.name)).toEqual([
      '9XM',
      'DW English',
    ]);
    expect(pinned.slice(2).map((c) => c.name)).toEqual([
      'DD National',
      'DD News',
      'DD Podhigai',
      'Custom Studio Feed',
    ]);
  });
});

describe('rankChannelsForQuery', () => {
  it('preserves input order when query is empty or whitespace', () => {
    expect(rankChannelsForQuery(SAMPLE_CHANNELS, '')).toEqual(SAMPLE_CHANNELS);
    expect(rankChannelsForQuery(SAMPLE_CHANNELS, '   ')).toEqual(SAMPLE_CHANNELS);
  });

  it('ranks exact, prefix, word-boundary, substring, and metadata matches in order', () => {
    const channels: Channel[] = [
      {
        id: 'meta',
        name: 'Alpha Broadcast',
        rawName: 'Alpha Broadcast',
        url: 'https://example.com/alpha.m3u8',
        categories: ['News'],
        country: 'India',
        language: 'English',
        sourceType: 'international',
      },
      {
        id: 'substring',
        name: 'MyNews24',
        rawName: 'MyNews24',
        url: 'https://example.com/mynews.m3u8',
        categories: ['General'],
        country: 'India',
        language: 'English',
        sourceType: 'international',
      },
      {
        id: 'word',
        name: 'DD News',
        rawName: 'DD News',
        url: 'https://example.com/ddnews.m3u8',
        categories: ['News'],
        country: 'India',
        language: 'Hindi',
        sourceType: 'freedish',
      },
      {
        id: 'prefix',
        name: 'News18 India',
        rawName: 'News18 India',
        url: 'https://example.com/news18.m3u8',
        categories: ['News'],
        country: 'India',
        language: 'Hindi',
        sourceType: 'freedish',
      },
      {
        id: 'exact',
        name: 'News',
        rawName: 'News',
        url: 'https://example.com/news.m3u8',
        categories: ['News'],
        country: 'India',
        language: 'English',
        sourceType: 'international',
      },
    ];

    expect(rankChannelsForQuery(channels, 'news').map((c) => c.id)).toEqual([
      'exact',
      'prefix',
      'word',
      'substring',
      'meta',
    ]);
  });
});

describe('getRecommendedChannelsForSearch', () => {
  const REC_CATALOG: Channel[] = [
    ...SAMPLE_CHANNELS,
    {
      id: 'freedish_ddindia',
      name: 'DD India',
      rawName: 'DD India (1080p)',
      url: 'https://example.in/ddindia.m3u8',
      categories: ['News', 'Public'],
      country: 'India',
      language: 'English',
      qualityBadge: '1080p',
      sourceType: 'freedish',
      isFreeDishHighlight: true,
    },
    {
      id: 'freedish_aajtak',
      name: 'Aaj Tak',
      rawName: 'Aaj Tak',
      url: 'https://example.in/aajtak.m3u8',
      categories: ['News'],
      country: 'India',
      language: 'Hindi',
      sourceType: 'freedish',
      isFreeDishHighlight: true,
    },
    {
      id: 'international_france24_en',
      name: 'France 24 English',
      rawName: 'France 24 English (1080p)',
      url: 'https://example.fr/f24en.m3u8',
      categories: ['News'],
      country: 'France',
      language: 'English',
      qualityBadge: '1080p',
      sourceType: 'international',
    },
    {
      id: 'international_france24_fr',
      name: 'France 24 Francais',
      rawName: 'France 24 Francais (1080p)',
      url: 'https://example.fr/f24fr.m3u8',
      categories: ['News'],
      country: 'France',
      language: 'French',
      qualityBadge: '1080p',
      sourceType: 'international',
    },
  ];

  it('returns empty array when query is empty or whitespace', () => {
    expect(
      getRecommendedChannelsForSearch(REC_CATALOG, '', [], new Set()),
    ).toEqual([]);
    expect(
      getRecommendedChannelsForSearch(REC_CATALOG, '   ', REC_CATALOG.slice(0, 1), new Set()),
    ).toEqual([]);
  });

  it('excludes already matched channels and ranks same-network and same-category channels first', () => {
    const matched = filterChannels(
      REC_CATALOG,
      { ...DEFAULT_FILTER, query: 'DD News' },
      new Set(),
    );
    const recs = getRecommendedChannelsForSearch(
      REC_CATALOG,
      'DD News',
      matched,
      new Set(),
      4,
    );

    expect(recs.map((c) => c.id)).not.toContain('freedish_ddnews');
    expect(recs.length).toBeGreaterThan(0);
    expect(recs.length).toBeLessThanOrEqual(4);
    expect(recs[0].id).toBe('freedish_ddindia');
    expect(recs.map((c) => c.id)).toContain('freedish_ddnational');
    expect(recs.map((c) => c.id)).toContain('freedish_aajtak');
  });

  it('recommends related network and language channels when searching an international channel', () => {
    const matched = filterChannels(
      REC_CATALOG,
      { ...DEFAULT_FILTER, query: 'France 24 English' },
      new Set(),
    );
    const recs = getRecommendedChannelsForSearch(
      REC_CATALOG,
      'France 24 English',
      matched,
      new Set(),
      3,
    );

    expect(recs.map((c) => c.id)).not.toContain('international_france24_en');
    expect(recs[0].id).toBe('international_france24_fr');
    expect(recs.map((c) => c.id)).toContain('international_dw');
  });

  it('suggests close typo matches in real time when exact matches are empty', () => {
    const recs = getRecommendedChannelsForSearch(
      REC_CATALOG,
      'DD Nwes',
      [],
      new Set(),
      4,
    );

    expect(recs.length).toBeGreaterThan(0);
    expect(recs[0].id).toBe('freedish_ddnews');
  });

  it('returns empty array for unrelated gibberish queries with zero matches', () => {
    expect(
      getRecommendedChannelsForSearch(REC_CATALOG, 'zzzxxyyqq99', [], new Set(), 6),
    ).toEqual([]);
  });

  it('respects the limit parameter and handles non-positive limits', () => {
    const matched = [REC_CATALOG[0]];
    expect(
      getRecommendedChannelsForSearch(REC_CATALOG, 'DD News', matched, new Set(), 0),
    ).toEqual([]);
    expect(
      getRecommendedChannelsForSearch(REC_CATALOG, 'DD News', matched, new Set(), 2),
    ).toHaveLength(2);
  });
});

import type {
  CatalogFacets,
  CatalogFilterState,
  Channel,
} from './types.js';

const FLAGSHIP_FREEDISH_ORDER: ReadonlyArray<RegExp> = [
  /^dd\s*national\b/i,
  /^dd\s*news\b/i,
  /^dd\s*india\b/i,
  /^dd\s*bharati\b/i,
  /^dd\s*sports\b/i,
  /^sansad\s*tv(\s*1)?\b/i,
  /^sansad\s*tv\s*2\b/i,
];

function getHighlightRank(channel: Channel): number {
  if (!channel.isFreeDishHighlight) {
    return Number.POSITIVE_INFINITY;
  }
  for (let i = 0; i < FLAGSHIP_FREEDISH_ORDER.length; i += 1) {
    if (FLAGSHIP_FREEDISH_ORDER[i].test(channel.name)) {
      return i;
    }
  }
  return FLAGSHIP_FREEDISH_ORDER.length;
}

export function filterChannels(
  channels: readonly Channel[],
  filter: CatalogFilterState,
  favoriteIds: ReadonlySet<string>,
): Channel[] {
  const normalizedQuery = filter.query.trim().toLowerCase();

  return channels.filter((channel) => {
    switch (filter.scope) {
      case 'freedish':
        if (channel.sourceType !== 'freedish') {
          return false;
        }
        break;
      case 'international':
        if (channel.sourceType !== 'international') {
          return false;
        }
        break;
      case 'favorites':
        if (!favoriteIds.has(channel.id)) {
          return false;
        }
        break;
      case 'imported':
        if (channel.sourceType !== 'imported') {
          return false;
        }
        break;
      case 'all':
      default:
        break;
    }

    if (filter.category !== 'ALL' && !channel.categories.includes(filter.category)) {
      return false;
    }
    if (filter.country !== 'ALL' && channel.country !== filter.country) {
      return false;
    }
    if (filter.language !== 'ALL' && channel.language !== filter.language) {
      return false;
    }

    if (normalizedQuery.length > 0) {
      const searchable = [
        channel.name,
        channel.rawName,
        channel.categories.join(' '),
        channel.country,
        channel.language,
        channel.tvgId ?? '',
      ]
        .join(' ')
        .toLowerCase();

      if (!searchable.includes(normalizedQuery)) {
        return false;
      }
    }

    return true;
  });
}

export function extractFacets(channels: readonly Channel[]): CatalogFacets {
  const categorySet = new Set<string>();
  const countrySet = new Set<string>();
  const languageSet = new Set<string>();

  for (const channel of channels) {
    for (const cat of channel.categories) {
      if (cat) {
        categorySet.add(cat);
      }
    }
    if (channel.country) {
      countrySet.add(channel.country);
    }
    if (channel.language) {
      languageSet.add(channel.language);
    }
  }

  const compareAlpha = (a: string, b: string): number =>
    a.localeCompare(b, 'en', { sensitivity: 'base' });

  return {
    categories: Array.from(categorySet).sort(compareAlpha),
    countries: Array.from(countrySet).sort(compareAlpha),
    languages: Array.from(languageSet).sort(compareAlpha),
  };
}

export function sortChannelsForDisplay(
  channels: readonly Channel[],
  favoriteIds: ReadonlySet<string>,
  options?: { pinFavorites?: boolean },
): Channel[] {
  const pinFavorites = Boolean(options?.pinFavorites);
  return [...channels].sort((a, b) => {
    if (pinFavorites) {
      const favA = favoriteIds.has(a.id) ? 0 : 1;
      const favB = favoriteIds.has(b.id) ? 0 : 1;
      if (favA !== favB) {
        return favA - favB;
      }
    }
    const rankA = getHighlightRank(a);
    const rankB = getHighlightRank(b);
    if (rankA !== rankB) {
      return rankA - rankB;
    }
    const byName = a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
    if (byName !== 0) {
      return byName;
    }
    return a.id.localeCompare(b.id);
  });
}

function getQueryMatchTier(channel: Channel, normalizedQuery: string): number {
  const name = channel.name.toLowerCase();
  if (name === normalizedQuery) {
    return 0;
  }
  if (name.startsWith(normalizedQuery)) {
    return 1;
  }
  const idx = name.indexOf(normalizedQuery);
  if (idx > 0) {
    const prev = name[idx - 1];
    if (prev === ' ' || prev === '-' || prev === '_' || prev === '/' || prev === ':') {
      return 2;
    }
    return 3;
  }
  return 4;
}

export function rankChannelsForQuery(
  channels: readonly Channel[],
  query: string,
): Channel[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (normalizedQuery.length === 0) {
    return [...channels];
  }
  return channels
    .map((channel, index) => ({
      channel,
      index,
      tier: getQueryMatchTier(channel, normalizedQuery),
    }))
    .sort((a, b) => {
      if (a.tier !== b.tier) {
        return a.tier - b.tier;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.channel);
}

const GENERIC_CHANNEL_TOKENS = new Set([
  'tv',
  'hd',
  'sd',
  'uhd',
  'fhd',
  '4k',
  '1080p',
  '720p',
  'live',
  'the',
  'and',
  'of',
  'in',
  'channel',
  'network',
  'plus',
]);

function tokenizeForSimilarity(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2);
}

function getPrimaryBrandToken(name: string): string | null {
  const tokens = tokenizeForSimilarity(name);
  for (const token of tokens) {
    if (!GENERIC_CHANNEL_TOKENS.has(token)) {
      return token;
    }
  }
  return tokens[0] ?? null;
}

function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 2) {
    return 3;
  }
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) {
    dp[i][0] = i;
  }
  for (let j = 0; j <= n; j += 1) {
    dp[0][j] = j;
  }
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

function scoreTokenMatch(queryToken: string, candidateTokens: readonly string[]): number {
  let best = 0;
  for (const token of candidateTokens) {
    if (token === queryToken) {
      return 6;
    }
    if (queryToken.length >= 2 && token.startsWith(queryToken)) {
      best = Math.max(best, 4);
      continue;
    }
    if (queryToken.length >= 3 && token.includes(queryToken)) {
      best = Math.max(best, 2.5);
      continue;
    }
    if (queryToken.length >= 3 && token.length >= 3) {
      const maxEdits = Math.max(queryToken.length, token.length) >= 6 ? 2 : 1;
      const dist = damerauLevenshtein(queryToken, token);
      if (dist <= maxEdits) {
        best = Math.max(best, dist === 1 ? 3.5 : 2);
      }
    }
  }
  return best;
}

export function getRecommendedChannelsForSearch(
  allChannels: readonly Channel[],
  query: string,
  matchedChannels: readonly Channel[],
  favoriteIds: ReadonlySet<string>,
  limit = 8,
): Channel[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (normalizedQuery.length === 0 || allChannels.length === 0 || limit <= 0) {
    return [];
  }

  const matchedIds = new Set(matchedChannels.map((c) => c.id));
  const queryTokens = tokenizeForSimilarity(normalizedQuery);
  const anchors = matchedChannels.slice(0, 3).map((channel, index) => ({
    channel,
    weight: 3 - index,
    brandToken: getPrimaryBrandToken(channel.name),
    nameTokens: new Set(
      tokenizeForSimilarity(channel.name).filter((t) => !GENERIC_CHANNEL_TOKENS.has(t)),
    ),
    categories: new Set(channel.categories),
  }));

  const scored: Array<{ channel: Channel; score: number }> = [];

  for (const candidate of allChannels) {
    if (matchedIds.has(candidate.id)) {
      continue;
    }

    let relevance = 0;
    const candidateNameTokens = tokenizeForSimilarity(candidate.name);
    const candidateBrand = getPrimaryBrandToken(candidate.name);

    if (anchors.length > 0) {
      const candidateMeaningful = candidateNameTokens.filter(
        (t) => !GENERIC_CHANNEL_TOKENS.has(t),
      );
      for (const anchor of anchors) {
        let anchorScore = 0;
        if (
          anchor.brandToken &&
          candidateBrand &&
          anchor.brandToken === candidateBrand
        ) {
          anchorScore += 6;
        }
        let sharedNameTokens = 0;
        for (const token of candidateMeaningful) {
          if (anchor.nameTokens.has(token) && token !== anchor.brandToken) {
            sharedNameTokens += 1;
          }
        }
        anchorScore += Math.min(sharedNameTokens, 3) * 2;

        let sharedCategories = 0;
        for (const cat of candidate.categories) {
          if (anchor.categories.has(cat)) {
            sharedCategories += 1;
          }
        }
        anchorScore += Math.min(sharedCategories, 3) * 3.5;
        if (
          anchor.channel.categories[0] &&
          candidate.categories[0] === anchor.channel.categories[0]
        ) {
          anchorScore += 2;
        }

        if (anchor.channel.language && candidate.language === anchor.channel.language) {
          anchorScore += 4;
        }
        if (anchor.channel.country && candidate.country === anchor.channel.country) {
          anchorScore += 2;
        }
        relevance += anchorScore * anchor.weight;
      }
    } else if (queryTokens.length > 0) {
      const metadataTokens = tokenizeForSimilarity(
        [candidate.categories.join(' '), candidate.country, candidate.language].join(' '),
      );
      let matchedTokenCount = 0;
      let tokenScore = 0;
      for (const qToken of queryTokens) {
        const nameScore = scoreTokenMatch(qToken, candidateNameTokens);
        const metaScore = scoreTokenMatch(qToken, metadataTokens) * 0.5;
        const s = Math.max(nameScore, metaScore);
        if (s > 0) {
          matchedTokenCount += 1;
          tokenScore += s;
        }
      }
      if (matchedTokenCount > 0) {
        relevance = tokenScore + matchedTokenCount * 2;
      }
    }

    if (relevance <= 0) {
      continue;
    }

    let tieBreakBonus = 0;
    if (candidate.isFreeDishHighlight) {
      tieBreakBonus += 1.5;
    }
    if (favoriteIds.has(candidate.id)) {
      tieBreakBonus += 1;
    }
    if (candidate.qualityBadge === '1080p') {
      tieBreakBonus += 0.5;
    }

    scored.push({ channel: candidate, score: relevance + tieBreakBonus });
  }

  return scored
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      const byName = a.channel.name.localeCompare(b.channel.name, 'en', {
        sensitivity: 'base',
      });
      if (byName !== 0) {
        return byName;
      }
      return a.channel.id.localeCompare(b.channel.id);
    })
    .slice(0, limit)
    .map((entry) => entry.channel);
}

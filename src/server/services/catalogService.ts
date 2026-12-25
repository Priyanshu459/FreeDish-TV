import type { Readable } from 'node:stream';
import { normalizeHttpUrl, parseM3U } from '../../shared/m3uParser.js';
import type {
  CatalogResponse,
  Channel,
  ChannelSourceType,
} from '../../shared/types.js';
import { getFallbackChannels } from '../data/fallbackCatalog.js';
import { safeFetch, type SsrfPolicyOptions } from '../security/ssrf.js';

const CACHE_TTL_MS = 15 * 60 * 1000;
const LIVE_FETCH_TIMEOUT_MS = 8_000;
const MAX_CATALOG_PLAYLIST_BYTES = 10 * 1024 * 1024;
const MAX_CATALOG_CHANNELS = 1_500;
const UNRELIABLE_LIVE_HOSTS = new Set(['freem3u.xyz']);
const BROKEN_LIVE_HOSTS = new Set(['58.147.140.106', 'bantel-cdn1.iptvperu.tv']);
const EKTV_VIDEO_ONLY_RE = /^(https?:\/\/fta\.ektv\.in\/live\/\d+)\/\d+_0\.m3u8$/i;
const PAKISTANI_TVG_ID_RE = /\.pk(?:@|$)/i;
const PAKISTANI_NAME_RE = /\bpakistan\b/i;
const PAKISTANI_BROADCASTER_RE =
  /\b(geo\s*(?:news|tv|super|kahani|tez|entertainment)|harpal\s*geo|ary\s*(?:news|digital|qtv|zindagi|musik)|hum\s*(?:tv|news|masala|sitaray)|samaa|ptv\s*(?:home|news|sports|world|global|national|bolan|parliament)|dunya\s*news|express\s*(?:news|entertainment)|bol\s*(?:news|entertainment)|dawn\s*news|92\s*news|aaj\s*(?:news|entertainment)|neo\s*news|abb\s*takk|24\s*news\s*hd|city\s*42|lahore\s*news|discover\s*pakistan|madani\s*channel)\b/i;

function normalizeLiveStreamUrl(rawUrl: string): string {
  const match = rawUrl.match(EKTV_VIDEO_ONLY_RE);
  if (match) {
    return `${match[1]}/master.m3u8`;
  }
  return rawUrl;
}

function isUnreliableLiveHost(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    return UNRELIABLE_LIVE_HOSTS.has(hostname);
  } catch {
    return false;
  }
}

export function isBrokenLiveHost(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    return BROKEN_LIVE_HOSTS.has(hostname);
  } catch {
    return false;
  }
}

export function isExcludedPakistaniChannel(channel: Channel): boolean {
  const country = channel.country.trim().toLowerCase();
  if (country === 'pakistan' || country === 'pk') {
    return true;
  }
  if (channel.tvgId && PAKISTANI_TVG_ID_RE.test(channel.tvgId.trim())) {
    return true;
  }
  if (
    PAKISTANI_NAME_RE.test(channel.name) ||
    PAKISTANI_NAME_RE.test(channel.rawName) ||
    PAKISTANI_BROADCASTER_RE.test(channel.name) ||
    PAKISTANI_BROADCASTER_RE.test(channel.rawName)
  ) {
    return true;
  }
  try {
    const hostname = new URL(channel.url).hostname.toLowerCase();
    if (
      hostname === 'mjunoon.tv' ||
      hostname.endsWith('.mjunoon.tv') ||
      hostname.endsWith('.pk')
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function isAllowedCatalogChannel(channel: Channel): boolean {
  return !isExcludedPakistaniChannel(channel) && !isBrokenLiveHost(channel.url);
}

interface LiveFeedConfig {
  id: string;
  label: string;
  url: string;
  sourceType: ChannelSourceType;
  defaultCountry: string;
  defaultLanguage?: string;
}

const LIVE_FEEDS: ReadonlyArray<LiveFeedConfig> = [
  {
    id: 'iptv-org-in',
    label: 'Indian Free Dish & FTA (iptv-org/in)',
    url: 'https://iptv-org.github.io/iptv/countries/in.m3u',
    sourceType: 'freedish',
    defaultCountry: 'India',
  },
  {
    id: 'iptv-org-int',
    label: 'International FTA (iptv-org/int)',
    url: 'https://iptv-org.github.io/iptv/countries/int.m3u',
    sourceType: 'international',
    defaultCountry: 'International',
  },
];

export interface CatalogServiceOptions {
  disableLiveFetch?: boolean;
  ssrfPolicy?: SsrfPolicyOptions;
  liveFeeds?: ReadonlyArray<LiveFeedConfig>;
}

interface CachedCatalog {
  expiresAt: number;
  response: CatalogResponse;
}

async function readStreamTextBounded(
  stream: Readable,
  maxBytes: number,
  timeoutMs: number,
  abortFn: () => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        abortFn();
        reject(new Error('Catalog stream read timed out.'));
      }
    }, timeoutMs);

    stream.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        settled = true;
        clearTimeout(timer);
        abortFn();
        reject(new Error('Catalog playlist exceeded maximum size limit.'));
        return;
      }
      chunks.push(buf);
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    stream.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

function enrichChannel(target: Channel, source: Channel): void {
  if (!target.logo && source.logo) {
    target.logo = source.logo;
  }
  if (!target.tvgId && source.tvgId) {
    target.tvgId = source.tvgId;
  }
  if (!target.qualityBadge && source.qualityBadge) {
    target.qualityBadge = source.qualityBadge;
  }
  if (!target.isFreeDishHighlight && source.isFreeDishHighlight) {
    target.isFreeDishHighlight = true;
  }
  if (target.language === 'Multilingual' && source.language !== 'Multilingual') {
    target.language = source.language;
  }
  if (source.categories.length > 0) {
    const merged = new Set(target.categories);
    for (const cat of source.categories) {
      if (cat && !merged.has(cat)) {
        merged.add(cat);
      }
    }
    target.categories = Array.from(merged);
  }
}

function getChannelIdentityKey(channel: Channel): string | null {
  if (channel.tvgId && channel.tvgId.trim().length > 0) {
    const raw = channel.tvgId.trim().toLowerCase();
    const [base, qualifier = ''] = raw.split('@');
    if (base) {
      const normalizedQualifier =
        !qualifier || /^(hd|sd|fhd|uhd|4k|1080p|720p|576p|480p)$/.test(qualifier)
          ? ''
          : `@${qualifier}`;
      return `tvg:${base}${normalizedQualifier}`;
    }
  }
  const normalizedName = channel.name
    .toLowerCase()
    .replace(/\b(hd|sd|fhd|uhd|4k|1080p|720p|576p|480p)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!normalizedName) {
    return null;
  }
  return `name:${channel.sourceType}|${channel.country.toLowerCase()}|${normalizedName}`;
}

function mergeChannels(
  primary: readonly Channel[],
  secondary: readonly Channel[],
): Channel[] {
  const byUrl = new Map<string, Channel>();

  const insert = (channel: Channel) => {
    const key = normalizeHttpUrl(channel.url) ?? channel.url;
    const existing = byUrl.get(key);
    if (!existing) {
      byUrl.set(key, { ...channel, categories: [...channel.categories] });
      return;
    }

    enrichChannel(existing, channel);
  };

  for (const ch of primary) {
    insert(ch);
  }
  for (const ch of secondary) {
    insert(ch);
  }

  return Array.from(byUrl.values());
}

/**
 * Merges live feed channels with curated fallback channels, preferring live
 * URLs whenever both share the same channel identity (base tvgId or normalized
 * name/country), while copying highlight/logo/language metadata from fallback.
 * Known unreliable aggregator hosts (e.g. freem3u.xyz) never override verified
 * fallback broadcaster/FAST URLs.
 */
function mergeChannelsWithPreference(
  liveChannels: readonly Channel[],
  fallbackChannels: readonly Channel[],
): Channel[] {
  const normalizedLive = liveChannels.map((ch) => {
    const nextUrl = normalizeLiveStreamUrl(ch.url);
    return nextUrl === ch.url ? ch : { ...ch, url: nextUrl };
  });
  const mergedLive = mergeChannels(normalizedLive, []);
  const byUrl = new Map<string, Channel>();
  const byIdentity = new Map<string, Channel>();

  for (const ch of mergedLive) {
    const urlKey = normalizeHttpUrl(ch.url) ?? ch.url;
    byUrl.set(urlKey, ch);
    const idKey = getChannelIdentityKey(ch);
    if (idKey && !byIdentity.has(idKey)) {
      byIdentity.set(idKey, ch);
    }
  }

  for (const rawFb of fallbackChannels) {
    const normalizedFbUrl = normalizeLiveStreamUrl(rawFb.url);
    const fb: Channel =
      normalizedFbUrl === rawFb.url ? rawFb : { ...rawFb, url: normalizedFbUrl };
    const urlKey = normalizeHttpUrl(fb.url) ?? fb.url;
    const existingByUrl = byUrl.get(urlKey);
    if (existingByUrl) {
      enrichChannel(existingByUrl, fb);
      continue;
    }
    const idKey = getChannelIdentityKey(fb);
    const existingById = idKey ? byIdentity.get(idKey) : undefined;
    if (existingById) {
      if (isUnreliableLiveHost(existingById.url) && !isUnreliableLiveHost(fb.url)) {
        const oldUrlKey = normalizeHttpUrl(existingById.url) ?? existingById.url;
        byUrl.delete(oldUrlKey);
        const preferred: Channel = { ...fb, categories: [...fb.categories] };
        enrichChannel(preferred, existingById);
        byUrl.set(urlKey, preferred);
        byIdentity.set(idKey!, preferred);
        continue;
      }
      enrichChannel(existingById, fb);
      continue;
    }
    const copy: Channel = { ...fb, categories: [...fb.categories] };
    byUrl.set(urlKey, copy);
    if (idKey) {
      byIdentity.set(idKey, copy);
    }
  }

  return Array.from(byUrl.values());
}

function scoreChannelForCap(ch: Channel): number {
  let score = 0;
  if (ch.isFreeDishHighlight) score += 1000;
  if (ch.sourceType === 'freedish') score += 200;
  try {
    const host = new URL(ch.url).hostname.toLowerCase();
    if (host === 'edge02.cdn.omxx.net') {
      score += 150;
    }
  } catch {
    // ignore invalid URL
  }
  if (ch.categories.some((cat) => cat.toLowerCase() === 'kids')) {
    score += 60;
  }
  if (ch.url.startsWith('https://')) score += 50;
  if (ch.logo) score += 25;
  if (ch.qualityBadge === '1080p') score += 15;
  else if (ch.qualityBadge === '720p') score += 10;
  return score;
}

function capCatalogChannels(channels: Channel[], limit: number): Channel[] {
  if (channels.length <= limit) {
    return channels;
  }
  const ranked = [...channels].sort((a, b) => {
    const diff = scoreChannelForCap(b) - scoreChannelForCap(a);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
  });
  return ranked.slice(0, limit);
}

export class CatalogService {
  private readonly disableLiveFetch: boolean;
  private readonly ssrfPolicy?: SsrfPolicyOptions;
  private readonly liveFeeds: ReadonlyArray<LiveFeedConfig>;
  private cache: CachedCatalog | null = null;
  private inflight: Promise<CatalogResponse> | null = null;

  constructor(options: CatalogServiceOptions = {}) {
    this.disableLiveFetch = Boolean(options.disableLiveFetch);
    this.ssrfPolicy = options.ssrfPolicy;
    this.liveFeeds = options.liveFeeds ?? LIVE_FEEDS;
  }

  async getCatalog(): Promise<CatalogResponse> {
    const now = Date.now();
    if (this.cache && now < this.cache.expiresAt) {
      return {
        channels: this.cache.response.channels,
        meta: {
          ...this.cache.response.meta,
          sources: this.cache.response.meta.sources.map((source) => ({
            ...source,
            status: source.status === 'live' ? 'cached' : source.status,
          })),
        },
      };
    }

    if (this.inflight) {
      return this.inflight;
    }

    this.inflight = this.buildCatalog()
      .then((response) => {
        this.cache = {
          expiresAt: Date.now() + CACHE_TTL_MS,
          response,
        };
        return response;
      })
      .finally(() => {
        this.inflight = null;
      });

    return this.inflight;
  }

  private async fetchFeed(
    feed: LiveFeedConfig,
    fallbackChannels: Channel[],
  ): Promise<{
    channels: Channel[];
    sourceMeta: CatalogResponse['meta']['sources'][number];
    usedFallback: boolean;
  }> {
    const safeFallback = fallbackChannels.filter(isAllowedCatalogChannel);
    if (this.disableLiveFetch) {
      return {
        channels: safeFallback,
        sourceMeta: {
          id: feed.id,
          label: feed.label,
          status: 'fallback',
          count: safeFallback.length,
        },
        usedFallback: true,
      };
    }

    try {
      const startedAt = Date.now();
      const response = await safeFetch(feed.url, {
        method: 'GET',
        timeoutMs: LIVE_FETCH_TIMEOUT_MS,
        ssrfPolicy: this.ssrfPolicy,
        headers: {
          Accept: 'audio/x-mpegurl, application/vnd.apple.mpegurl, text/plain, */*',
          'User-Agent': 'FreeDish-World-FTA-TV/1.0',
        },
      });

      if (response.status >= 400 || !response.bodyStream) {
        response.abort();
        throw new Error(`HTTP ${response.status}`);
      }

      const elapsed = Date.now() - startedAt;
      const remaining = Math.max(1_000, LIVE_FETCH_TIMEOUT_MS - elapsed);
      const rawText = await readStreamTextBounded(
        response.bodyStream,
        MAX_CATALOG_PLAYLIST_BYTES,
        remaining,
        response.abort,
      );

      const parsed = parseM3U(rawText, {
        sourceType: feed.sourceType,
        defaultCountry: feed.defaultCountry,
        defaultLanguage: feed.defaultLanguage,
      });

      const filteredLive = parsed.channels.filter(isAllowedCatalogChannel);
      if (filteredLive.length === 0) {
        throw new Error('Parsed 0 channels from live feed.');
      }

      const merged = mergeChannelsWithPreference(
        filteredLive,
        safeFallback,
      );
      return {
        channels: merged,
        sourceMeta: {
          id: feed.id,
          label: feed.label,
          status: 'live',
          count: merged.length,
        },
        usedFallback: false,
      };
    } catch {
      return {
        channels: safeFallback,
        sourceMeta: {
          id: feed.id,
          label: feed.label,
          status: 'fallback',
          count: safeFallback.length,
        },
        usedFallback: true,
      };
    }
  }

  private async buildCatalog(): Promise<CatalogResponse> {
    const fallback = getFallbackChannels();
    const feedPairs = this.liveFeeds.map((feed) => ({
      feed,
      fallbackChannels:
        feed.sourceType === 'freedish'
          ? fallback.freedish
          : fallback.international,
    }));

    const results = await Promise.all(
      feedPairs.map(({ feed, fallbackChannels }) =>
        this.fetchFeed(feed, fallbackChannels),
      ),
    );

    let combined: Channel[] = [];
    for (const res of results) {
      combined = mergeChannels(combined, res.channels);
    }

    const cappedChannels = capCatalogChannels(combined, MAX_CATALOG_CHANNELS);
    const usedFallback = results.some((res) => res.usedFallback);

    return {
      channels: cappedChannels,
      meta: {
        fetchedAt: new Date().toISOString(),
        usedFallback,
        sources: results.map((res) => res.sourceMeta),
      },
    };
  }
}

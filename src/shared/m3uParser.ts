import type { Channel, ChannelSourceType } from './types.js';

export interface ParseM3UOptions {
  sourceType: ChannelSourceType;
  playlistId?: string;
  defaultCountry?: string;
  defaultLanguage?: string;
}

export interface ParseM3UStats {
  totalEntries: number;
  parsedCount: number;
  skippedInvalid: number;
  duplicatesRemoved: number;
}

export interface ParseM3UResult {
  channels: Channel[];
  stats: ParseM3UStats;
}

interface PendingExtInf {
  rawTitle: string;
  attrs: Record<string, string>;
}

interface PendingVlcOpts {
  userAgent?: string;
  referrer?: string;
}

const COUNTRY_CODE_MAP: Record<string, string> = {
  in: 'India',
  uk: 'United Kingdom',
  gb: 'United Kingdom',
  us: 'United States',
  de: 'Germany',
  fr: 'France',
  jp: 'Japan',
  qa: 'Qatar',
  ae: 'UAE',
  es: 'Spain',
  sg: 'Singapore',
  au: 'Australia',
  ca: 'Canada',
  it: 'Italy',
  ru: 'Russia',
  kr: 'South Korea',
  cn: 'China',
  br: 'Brazil',
  pk: 'Pakistan',
  bd: 'Bangladesh',
  np: 'Nepal',
  lk: 'Sri Lanka',
  int: 'International',
};

const LANGUAGE_PATTERNS: Array<{ pattern: RegExp; language: string }> = [
  { pattern: /\b(telugu|dd\s*yadagiri|dd\s*saptagiri)\b/i, language: 'Telugu' },
  { pattern: /\b(tamil|dd\s*podhigai|dd\s*tamil)\b/i, language: 'Tamil' },
  { pattern: /\b(bengali|bangla|dd\s*bangla)\b/i, language: 'Bengali' },
  { pattern: /\b(marathi|dd\s*sahyadri)\b/i, language: 'Marathi' },
  { pattern: /\b(punjabi|dd\s*punjabi)\b/i, language: 'Punjabi' },
  { pattern: /\b(malayalam|dd\s*malayalam)\b/i, language: 'Malayalam' },
  { pattern: /\b(kannada|dd\s*chandana)\b/i, language: 'Kannada' },
  { pattern: /\b(gujarati|dd\s*girnar)\b/i, language: 'Gujarati' },
  { pattern: /\b(odia|oriya|dd\s*odia)\b/i, language: 'Odia' },
  { pattern: /\b(urdu|dd\s*kashir|dd\s*urdu)\b/i, language: 'Urdu' },
  { pattern: /\b(bhojpuri|dd\s*bihar)\b/i, language: 'Bhojpuri' },
  { pattern: /\b(assamese|dd\s*assam|dd\s*north\s*east)\b/i, language: 'Assamese' },
  {
    pattern:
      /\b(dd\s*india|wion|dw\s*english|france\s*24|al\s*jazeera|nhk\s*world|cna|euronews|bbc|cnn|ndtv\s*24x7|times\s*now|republic\s*world|cnbc|english)\b/i,
    language: 'English',
  },
  {
    pattern:
      /\b(dd\s*national|dd\s*news|dd\s*bharati|dd\s*kisan|dd\s*sports|sansad\s*tv|aaj\s*tak|abp\s*news|zee\s*news|india\s*tv|news18\s*india|hindi)\b/i,
    language: 'Hindi',
  },
];

const QUALITY_REGEX =
  /\((2160p|1440p|1080p|720p|576p|480p|360p|240p)\)|\[(2160p|1440p|1080p|720p|576p|480p|360p|240p)\]|\b(2160p|1440p|1080p|720p|576p|480p|360p|240p)\b/i;

const NOISE_TAG_REGEX =
  /\s*(?:\[(?:geo-blocked|not\s*24\/7|offline|2160p|1440p|1080p|720p|576p|480p|360p|240p)\]|\((?:geo-blocked|not\s*24\/7|offline|2160p|1440p|1080p|720p|576p|480p|360p|240p)\))/gi;

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return /\s/.test(value);
}

export function normalizeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || hasControlOrWhitespace(trimmed)) {
    return null;
  }

  const schemeMatch = /^(https?):\/\/(.*)$/i.exec(trimmed);
  if (!schemeMatch) {
    return null;
  }

  const scheme = schemeMatch[1].toLowerCase();
  const rest = schemeMatch[2];
  if (!rest) {
    return null;
  }

  let slashIdx = rest.length;
  for (let i = 0; i < rest.length; i += 1) {
    const ch = rest[i];
    if (ch === '/' || ch === '?' || ch === '#') {
      slashIdx = i;
      break;
    }
  }

  const authority = rest.slice(0, slashIdx);
  let suffix = rest.slice(slashIdx);
  if (!authority) {
    return null;
  }

  let userInfo = '';
  let hostPort = authority;
  const atIdx = authority.lastIndexOf('@');
  if (atIdx !== -1) {
    userInfo = authority.slice(0, atIdx + 1);
    hostPort = authority.slice(atIdx + 1);
  }
  if (!hostPort) {
    return null;
  }

  let normalizedHostPort = '';
  if (hostPort.startsWith('[')) {
    const closeBracket = hostPort.indexOf(']');
    if (closeBracket === -1 || closeBracket === 1) {
      return null;
    }
    const ipv6Host = hostPort.slice(0, closeBracket + 1).toLowerCase();
    const portPart = hostPort.slice(closeBracket + 1);
    if (portPart && !/^:\d+$/.test(portPart)) {
      return null;
    }
    const isDefaultPort =
      (scheme === 'http' && portPart === ':80') ||
      (scheme === 'https' && portPart === ':443');
    normalizedHostPort = isDefaultPort ? ipv6Host : `${ipv6Host}${portPart}`;
  } else {
    const colonIdx = hostPort.indexOf(':');
    let host = hostPort;
    let portPart = '';
    if (colonIdx !== -1) {
      host = hostPort.slice(0, colonIdx);
      portPart = hostPort.slice(colonIdx);
      if (!/^:\d+$/.test(portPart)) {
        return null;
      }
    }
    host = host.toLowerCase();
    if (!host) {
      return null;
    }
    const isDefaultPort =
      (scheme === 'http' && portPart === ':80') ||
      (scheme === 'https' && portPart === ':443');
    normalizedHostPort = isDefaultPort ? host : `${host}${portPart}`;
  }

  if (!suffix) {
    suffix = '/';
  } else if (suffix.startsWith('?') || suffix.startsWith('#')) {
    suffix = `/${suffix}`;
  }

  return `${scheme}://${userInfo}${normalizedHostPort}${suffix}`;
}

export function computeChannelId(
  sourceType: ChannelSourceType,
  normalizedUrl: string,
): string {
  const input = `${sourceType}\0${normalizedUrl}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;

  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;

    h2 ^= code + ((i & 0xff) << 8);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    h2 = ((h2 << 13) | (h2 >>> 19)) >>> 0;
  }

  const hex1 = h1.toString(16).padStart(8, '0');
  const hex2 = h2.toString(16).padStart(8, '0');
  return `${sourceType}_${hex1}${hex2}`;
}

function unescapeQuoted(value: string): string {
  return value.replace(/\\(["'\\])/g, '$1').trim();
}

function parseExtInf(line: string): PendingExtInf {
  const rest = line.slice(line.indexOf(':') + 1);
  let quoteChar: '"' | "'" | null = null;
  let escaped = false;
  let commaIdx = -1;

  for (let i = 0; i < rest.length; i += 1) {
    const ch = rest[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quoteChar !== null) {
      if (ch === '\\') {
        escaped = true;
      } else if (ch === quoteChar) {
        quoteChar = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quoteChar = ch;
    } else if (ch === ',') {
      commaIdx = i;
      break;
    }
  }

  const headerPart = (commaIdx >= 0 ? rest.slice(0, commaIdx) : rest).trim();
  const rawTitle = commaIdx >= 0 ? rest.slice(commaIdx + 1).trim() : '';

  const attrsPart = headerPart.replace(/^[+-]?\d+(?:\.\d+)?(?=\s|$)/, '').trim();
  const attrs: Record<string, string> = {};
  const attrRegex =
    /([a-zA-Z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s"']+))/g;

  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(attrsPart)) !== null) {
    const key = match[1].toLowerCase();
    const val =
      match[2] !== undefined
        ? unescapeQuoted(match[2])
        : match[3] !== undefined
          ? unescapeQuoted(match[3])
          : (match[4] ?? '').trim();
    if (val) {
      attrs[key] = val;
    }
  }

  return { rawTitle, attrs };
}

function extractNameFromUrl(normalizedUrl: string): string {
  const withoutScheme = normalizedUrl.replace(/^https?:\/\//i, '');
  const slashIdx = withoutScheme.indexOf('/');
  const host = (slashIdx === -1 ? withoutScheme : withoutScheme.slice(0, slashIdx)).replace(
    /:\d+$/,
    '',
  );
  const pathPart =
    slashIdx === -1 ? '' : withoutScheme.slice(slashIdx + 1).split(/[?#]/)[0] ?? '';
  const segments = pathPart.split('/').filter(Boolean);
  const lastSeg = segments.length > 0 ? segments[segments.length - 1] : '';
  const stem = lastSeg.replace(/\.(m3u8?|ts|mp4)$/i, '');
  if (stem && stem.toLowerCase() !== 'index' && stem.toLowerCase() !== 'playlist') {
    return `${host} — ${stem}`;
  }
  return host || 'Live Stream';
}

function parseCategories(groupTitle?: string): string[] {
  if (!groupTitle) {
    return ['General'];
  }
  const parts = groupTitle
    .split(/[;,]/)
    .map((part) => part.trim())
    .filter(Boolean);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const key = part.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(part);
    }
  }
  return unique.length > 0 ? unique : ['General'];
}

function normalizeCountryValue(rawCountry?: string): string | undefined {
  if (!rawCountry) {
    return undefined;
  }
  const first = rawCountry.split(/[;,]/)[0]?.trim();
  if (!first) {
    return undefined;
  }
  const mapped = COUNTRY_CODE_MAP[first.toLowerCase()];
  if (mapped) {
    return mapped;
  }
  return first;
}

function inferCountryFromTvgId(tvgId?: string): string | undefined {
  if (!tvgId) {
    return undefined;
  }
  const match = /\.([a-z]{2,3})(?:@|$)/i.exec(tvgId.trim());
  if (!match) {
    return undefined;
  }
  return COUNTRY_CODE_MAP[match[1].toLowerCase()];
}

function normalizeLanguageValue(rawLanguage?: string): string | undefined {
  if (!rawLanguage) {
    return undefined;
  }
  const first = rawLanguage.split(/[;,]/)[0]?.trim();
  return first || undefined;
}

function inferLanguage(
  rawName: string,
  tvgId: string | undefined,
  categories: string[],
  defaultLanguage?: string,
): string {
  const haystack = `${rawName} ${tvgId ?? ''} ${categories.join(' ')}`;
  for (const entry of LANGUAGE_PATTERNS) {
    if (entry.pattern.test(haystack)) {
      return entry.language;
    }
  }
  return defaultLanguage || 'Multilingual';
}

function extractQualityBadge(rawName: string): string | undefined {
  const match = QUALITY_REGEX.exec(rawName);
  if (!match) {
    return undefined;
  }
  const badge = match[1] ?? match[2] ?? match[3];
  return badge ? badge.toLowerCase() : undefined;
}

function cleanChannelName(rawName: string): string {
  const cleaned = rawName
    .replace(NOISE_TAG_REGEX, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || rawName.trim();
}

function detectFreeDishHighlight(
  sourceType: ChannelSourceType,
  name: string,
  tvgId?: string,
): boolean {
  if (sourceType !== 'freedish') {
    return false;
  }
  if (/^(dd\b|doordarshan\b|sansad\s*tv\b)/i.test(name)) {
    return true;
  }
  if (tvgId && /^(dd|doordarshan|sansadtv)/i.test(tvgId)) {
    return true;
  }
  return false;
}

function sanitizeHeaderValue(value?: string): string | undefined {
  if (!value) {
    return undefined;
  }
  let cleaned = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      cleaned += value[i];
    }
  }
  cleaned = cleaned.trim();
  return cleaned || undefined;
}

function mergeDuplicateChannel(existing: Channel, incoming: Channel): void {
  if (!existing.logo && incoming.logo) {
    existing.logo = incoming.logo;
  }
  if (!existing.tvgId && incoming.tvgId) {
    existing.tvgId = incoming.tvgId;
  }
  if (!existing.qualityBadge && incoming.qualityBadge) {
    existing.qualityBadge = incoming.qualityBadge;
  }
  if (!existing.httpUserAgent && incoming.httpUserAgent) {
    existing.httpUserAgent = incoming.httpUserAgent;
  }
  if (!existing.httpReferrer && incoming.httpReferrer) {
    existing.httpReferrer = incoming.httpReferrer;
  }
  if (
    existing.categories.length === 1 &&
    existing.categories[0] === 'General' &&
    !(incoming.categories.length === 1 && incoming.categories[0] === 'General')
  ) {
    existing.categories = incoming.categories;
  } else {
    const existingSet = new Set(existing.categories.map((c) => c.toLowerCase()));
    for (const cat of incoming.categories) {
      if (cat !== 'General' && !existingSet.has(cat.toLowerCase())) {
        existing.categories.push(cat);
        existingSet.add(cat.toLowerCase());
      }
    }
  }
  if (existing.country === 'International' && incoming.country !== 'International') {
    existing.country = incoming.country;
  }
  if (existing.language === 'Multilingual' && incoming.language !== 'Multilingual') {
    existing.language = incoming.language;
  }
  if (!existing.isFreeDishHighlight && incoming.isFreeDishHighlight) {
    existing.isFreeDishHighlight = true;
  }
}

export function parseM3U(
  content: string,
  options: ParseM3UOptions,
): ParseM3UResult {
  const normalizedContent = content.replace(/^\uFEFF/, '');
  const lines = normalizedContent.split(/\r?\n/);

  const channels: Channel[] = [];
  const seenByUrl = new Map<string, Channel>();
  const usedIds = new Set<string>();

  const stats: ParseM3UStats = {
    totalEntries: 0,
    parsedCount: 0,
    skippedInvalid: 0,
    duplicatesRemoved: 0,
  };

  let pendingExtInf: PendingExtInf | null = null;
  let pendingVlcOpts: PendingVlcOpts = {};
  let pendingExtGrp: string | undefined;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    if (line.startsWith('#')) {
      const upper = line.toUpperCase();
      if (upper.startsWith('#EXTINF:')) {
        if (pendingExtInf) {
          stats.skippedInvalid += 1;
        }
        pendingExtInf = parseExtInf(line);
        pendingVlcOpts = {};
        pendingExtGrp = undefined;
      } else if (upper.startsWith('#EXTVLCOPT:')) {
        const optBody = line.slice(line.indexOf(':') + 1).trim();
        const eqIdx = optBody.indexOf('=');
        if (eqIdx > 0) {
          const optKey = optBody.slice(0, eqIdx).trim().toLowerCase();
          const optVal = optBody.slice(eqIdx + 1).trim();
          if (optKey === 'http-user-agent') {
            pendingVlcOpts.userAgent = sanitizeHeaderValue(optVal);
          } else if (optKey === 'http-referrer' || optKey === 'http-referer') {
            const refUrl = normalizeHttpUrl(optVal);
            if (refUrl) {
              pendingVlcOpts.referrer = refUrl;
            }
          }
        }
      } else if (upper.startsWith('#EXTGRP:')) {
        const grp = line.slice(line.indexOf(':') + 1).trim();
        if (grp) {
          pendingExtGrp = grp;
        }
      }
      continue;
    }

    stats.totalEntries += 1;
    const normalizedUrl = normalizeHttpUrl(line);
    if (!normalizedUrl) {
      stats.skippedInvalid += 1;
      pendingExtInf = null;
      pendingVlcOpts = {};
      pendingExtGrp = undefined;
      continue;
    }

    const attrs = pendingExtInf?.attrs ?? {};
    const rawName =
      pendingExtInf?.rawTitle ||
      attrs['tvg-name'] ||
      extractNameFromUrl(normalizedUrl);

    const qualityBadge = extractQualityBadge(rawName);
    const name = cleanChannelName(rawName);
    const tvgId = attrs['tvg-id'] || undefined;
    const logo = attrs['tvg-logo']
      ? normalizeHttpUrl(attrs['tvg-logo']) ?? undefined
      : undefined;
    const categories = parseCategories(attrs['group-title'] ?? pendingExtGrp);
    const country =
      normalizeCountryValue(attrs['tvg-country']) ??
      inferCountryFromTvgId(tvgId) ??
      options.defaultCountry ??
      'International';
    const language =
      normalizeLanguageValue(attrs['tvg-language']) ??
      inferLanguage(rawName, tvgId, categories, options.defaultLanguage);

    const httpUserAgent =
      pendingVlcOpts.userAgent ?? sanitizeHeaderValue(attrs['http-user-agent']);
    const attrReferrer = attrs['http-referrer'] ?? attrs['http-referer'];
    const httpReferrer =
      pendingVlcOpts.referrer ??
      (attrReferrer ? normalizeHttpUrl(attrReferrer) ?? undefined : undefined);

    let id = computeChannelId(options.sourceType, normalizedUrl);
    const existing = seenByUrl.get(normalizedUrl);

    const channel: Channel = {
      id,
      name,
      rawName,
      url: normalizedUrl,
      ...(logo ? { logo } : {}),
      ...(tvgId ? { tvgId } : {}),
      categories,
      country,
      language,
      ...(qualityBadge ? { qualityBadge } : {}),
      sourceType: options.sourceType,
      ...(options.sourceType === 'imported' && options.playlistId
        ? { playlistId: options.playlistId }
        : {}),
      ...(httpUserAgent ? { httpUserAgent } : {}),
      ...(httpReferrer ? { httpReferrer } : {}),
      ...(detectFreeDishHighlight(options.sourceType, name, tvgId)
        ? { isFreeDishHighlight: true }
        : {}),
    };

    pendingExtInf = null;
    pendingVlcOpts = {};
    pendingExtGrp = undefined;

    if (existing) {
      stats.duplicatesRemoved += 1;
      mergeDuplicateChannel(existing, channel);
      continue;
    }

    if (usedIds.has(id)) {
      let suffix = 2;
      while (usedIds.has(`${id}_${suffix}`)) {
        suffix += 1;
      }
      id = `${id}_${suffix}`;
      channel.id = id;
    }

    usedIds.add(id);
    seenByUrl.set(normalizedUrl, channel);
    channels.push(channel);
    stats.parsedCount += 1;
  }

  if (pendingExtInf) {
    stats.skippedInvalid += 1;
  }

  return { channels, stats };
}

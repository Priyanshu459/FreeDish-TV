import type { ImportedPlaylist } from '../../shared/types.js';

export interface PlayerPrefs {
  volume: number;
  muted: boolean;
  theater: boolean;
  useProxy: boolean;
  pinFavorites: boolean;
}

export const STORAGE_KEYS = {
  favorites: 'freetv.v1.favorites',
  playlists: 'freetv.v1.playlists',
  lastChannelId: 'freetv.v1.lastChannelId',
  playerPrefs: 'freetv.v1.playerPrefs',
} as const;

const MAX_LAST_CHANNEL_ID_LENGTH = 256;
const MAX_SAVED_PLAYLISTS = 25;
const MAX_PLAYLIST_RAW_BYTES = 5 * 1024 * 1024;

export const DEFAULT_PLAYER_PREFS: PlayerPrefs = {
  volume: 0.85,
  muted: false,
  theater: false,
  useProxy: true,
  pinFavorites: false,
};

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadFavorites(): string[] {
  const storage = getSafeStorage();
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(STORAGE_KEYS.favorites);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && item.trim().length > 0 && !seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    }
    return result;
  } catch {
    return [];
  }
}

export function saveFavorites(ids: readonly string[]): void {
  const storage = getSafeStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(STORAGE_KEYS.favorites, JSON.stringify(ids));
  } catch {
    // Ignore quota or storage restriction errors
  }
}

function isValidPlaylistRecord(value: unknown): value is ImportedPlaylist {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const obj = value as Record<string, unknown>;
  const validKind =
    obj.sourceKind === 'url' || obj.sourceKind === 'file' || obj.sourceKind === 'text';

  return (
    typeof obj.id === 'string' &&
    obj.id.length > 0 &&
    typeof obj.name === 'string' &&
    validKind &&
    typeof obj.rawContent === 'string' &&
    obj.rawContent.length <= MAX_PLAYLIST_RAW_BYTES &&
    typeof obj.channelCount === 'number' &&
    Number.isFinite(obj.channelCount) &&
    typeof obj.updatedAt === 'string' &&
    (obj.sourceUrl === undefined || typeof obj.sourceUrl === 'string')
  );
}

export function loadPlaylists(): ImportedPlaylist[] {
  const storage = getSafeStorage();
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(STORAGE_KEYS.playlists);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(isValidPlaylistRecord).slice(0, MAX_SAVED_PLAYLISTS);
  } catch {
    return [];
  }
}

export function savePlaylists(playlists: readonly ImportedPlaylist[]): void {
  const storage = getSafeStorage();
  if (!storage) {
    return;
  }
  try {
    const bounded = playlists
      .filter((pl) => pl.rawContent.length <= MAX_PLAYLIST_RAW_BYTES)
      .slice(0, MAX_SAVED_PLAYLISTS);
    storage.setItem(STORAGE_KEYS.playlists, JSON.stringify(bounded));
  } catch {
    // Ignore quota or storage restriction errors
  }
}

export function loadLastChannelId(): string | null {
  const storage = getSafeStorage();
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(STORAGE_KEYS.lastChannelId);
    if (!raw) {
      return null;
    }
    // Support both raw string or JSON stringified value
    if (raw.startsWith('"')) {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === 'string' &&
        parsed.length > 0 &&
        parsed.length <= MAX_LAST_CHANNEL_ID_LENGTH
        ? parsed
        : null;
    }
    return raw.length > 0 && raw.length <= MAX_LAST_CHANNEL_ID_LENGTH ? raw : null;
  } catch {
    return null;
  }
}

export function saveLastChannelId(channelId: string | null): void {
  const storage = getSafeStorage();
  if (!storage) {
    return;
  }
  try {
    if (!channelId || channelId.length > MAX_LAST_CHANNEL_ID_LENGTH) {
      storage.removeItem(STORAGE_KEYS.lastChannelId);
    } else {
      storage.setItem(STORAGE_KEYS.lastChannelId, channelId);
    }
  } catch {
    // Ignore storage restriction errors
  }
}

export function clampVolume(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_PLAYER_PREFS.volume;
  }
  return Math.min(1, Math.max(0, value));
}

export function loadPlayerPrefs(): PlayerPrefs {
  const storage = getSafeStorage();
  if (!storage) {
    return { ...DEFAULT_PLAYER_PREFS };
  }
  try {
    const raw = storage.getItem(STORAGE_KEYS.playerPrefs);
    if (!raw) {
      return { ...DEFAULT_PLAYER_PREFS };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_PLAYER_PREFS };
    }
    const obj = parsed as Record<string, unknown>;
    return {
      volume:
        typeof obj.volume === 'number'
          ? clampVolume(obj.volume)
          : DEFAULT_PLAYER_PREFS.volume,
      muted:
        typeof obj.muted === 'boolean' ? obj.muted : DEFAULT_PLAYER_PREFS.muted,
      theater:
        typeof obj.theater === 'boolean'
          ? obj.theater
          : DEFAULT_PLAYER_PREFS.theater,
      useProxy:
        typeof obj.useProxy === 'boolean'
          ? obj.useProxy
          : DEFAULT_PLAYER_PREFS.useProxy,
      pinFavorites:
        typeof obj.pinFavorites === 'boolean'
          ? obj.pinFavorites
          : DEFAULT_PLAYER_PREFS.pinFavorites,
    };
  } catch {
    return { ...DEFAULT_PLAYER_PREFS };
  }
}

export function savePlayerPrefs(prefs: PlayerPrefs): void {
  const storage = getSafeStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(STORAGE_KEYS.playerPrefs, JSON.stringify(prefs));
  } catch {
    // Ignore storage restriction errors
  }
}

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import type {
  CatalogFacets,
  CatalogFilterState,
  CatalogResponse,
  Channel,
  ImportedPlaylist,
  StreamHealthStatus,
} from '../../shared/types.js';
import {
  extractFacets,
  filterChannels,
  getRecommendedChannelsForSearch,
  rankChannelsForQuery,
  sortChannelsForDisplay,
} from '../../shared/catalogFilter.js';
import { parseM3U } from '../../shared/m3uParser.js';
import { getApiAuthHeaders, resolveApiUrl } from '../api/baseUrl.js';
import {
  clampVolume,
  loadFavorites,
  loadLastChannelId,
  loadPlayerPrefs,
  loadPlaylists,
  saveFavorites,
  saveLastChannelId,
  savePlayerPrefs,
  savePlaylists,
  type PlayerPrefs,
} from './storage.js';

export type { PlayerPrefs };

export interface UseAppStateReturn {
  catalogMeta: CatalogResponse['meta'] | null;
  isLoadingCatalog: boolean;
  catalogError: string | null;
  allChannels: Channel[];
  filteredChannels: Channel[];
  recommendedChannels: Channel[];
  facets: CatalogFacets;
  filter: CatalogFilterState;
  setFilter: React.Dispatch<React.SetStateAction<CatalogFilterState>>;
  favoriteIds: ReadonlySet<string>;
  toggleFavorite: (channelId: string) => void;
  activeChannel: Channel | null;
  selectChannel: (channel: Channel) => void;
  selectPrevChannel: () => void;
  selectNextChannel: () => void;
  importedPlaylists: ImportedPlaylist[];
  addImportedPlaylist: (
    input: Omit<ImportedPlaylist, 'id' | 'channelCount' | 'updatedAt'>,
  ) => ImportedPlaylist;
  updateImportedPlaylist: (
    id: string,
    patch: Partial<Pick<ImportedPlaylist, 'name' | 'rawContent' | 'sourceUrl'>>,
  ) => void;
  removeImportedPlaylist: (id: string) => void;
  playerPrefs: PlayerPrefs;
  updatePlayerPrefs: (patch: Partial<PlayerPrefs>) => void;
  streamHealthByUrl: Readonly<Record<string, StreamHealthStatus>>;
  recordStreamHealth: (url: string, status: StreamHealthStatus) => void;
  statusMessage: string | null;
  retryCatalogLoad: () => void;
}

const INITIAL_FILTER: CatalogFilterState = {
  query: '',
  scope: 'all',
  category: 'ALL',
  country: 'ALL',
  language: 'ALL',
};

function generatePlaylistId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pl_${crypto.randomUUID()}`;
  }
  return `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function useAppState(): UseAppStateReturn {
  const [catalogChannels, setCatalogChannels] = useState<Channel[]>([]);
  const [catalogMeta, setCatalogMeta] = useState<CatalogResponse['meta'] | null>(null);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState<boolean>(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogEpoch, setCatalogEpoch] = useState<number>(0);

  const [favoriteList, setFavoriteList] = useState<string[]>(() => loadFavorites());
  const [importedPlaylists, setImportedPlaylists] = useState<ImportedPlaylist[]>(() =>
    loadPlaylists(),
  );
  const [activeChannelId, setActiveChannelId] = useState<string | null>(() =>
    loadLastChannelId(),
  );
  const [playerPrefs, setPlayerPrefs] = useState<PlayerPrefs>(() => loadPlayerPrefs());
  const [filter, setFilter] = useState<CatalogFilterState>(INITIAL_FILTER);
  const [streamHealthByUrl, setStreamHealthByUrl] = useState<
    Record<string, StreamHealthStatus>
  >({});
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const statusTimerRef = useRef<number | null>(null);

  const announceStatus = useCallback((message: string) => {
    setStatusMessage(message);
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
    }
    statusTimerRef.current = window.setTimeout(() => {
      setStatusMessage(null);
      statusTimerRef.current = null;
    }, 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (statusTimerRef.current !== null) {
        window.clearTimeout(statusTimerRef.current);
      }
    };
  }, []);

  const recordStreamHealth = useCallback((url: string, status: StreamHealthStatus) => {
    setStreamHealthByUrl((prev) => {
      if (prev[url] === status) {
        return prev;
      }
      return { ...prev, [url]: status };
    });
  }, []);

  const fetchSeqRef = useRef<number>(0);

  useEffect(() => {
    const seq = fetchSeqRef.current + 1;
    fetchSeqRef.current = seq;
    const controller = new AbortController();

    setIsLoadingCatalog(true);
    setCatalogError(null);

    fetch(resolveApiUrl('/api/catalog'), {
      signal: controller.signal,
      headers: getApiAuthHeaders(),
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Catalog request failed (HTTP ${res.status})`);
        }
        const data = (await res.json()) as CatalogResponse;
        if (fetchSeqRef.current !== seq || controller.signal.aborted) {
          return;
        }
        setCatalogChannels(Array.isArray(data.channels) ? data.channels : []);
        setCatalogMeta(data.meta ?? null);
        setIsLoadingCatalog(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || fetchSeqRef.current !== seq) {
          return;
        }
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Unable to load TV channel catalog.';
        setCatalogError(message);
        setIsLoadingCatalog(false);
      });

    return () => {
      controller.abort();
    };
  }, [catalogEpoch]);

  const retryCatalogLoad = useCallback(() => {
    setCatalogEpoch((prev) => prev + 1);
  }, []);

  const favoriteIds = useMemo<ReadonlySet<string>>(
    () => new Set(favoriteList),
    [favoriteList],
  );

  // Always parse imported playlists locally via parseM3U so Channel.id and playlistId
  // match deterministically across add, update, and reload hydration.
  const importedChannels = useMemo<Channel[]>(() => {
    const merged: Channel[] = [];
    const seenIds = new Set<string>();
    for (const pl of importedPlaylists) {
      const parsed = parseM3U(pl.rawContent, {
        sourceType: 'imported',
        playlistId: pl.id,
      });
      for (const ch of parsed.channels) {
        if (!seenIds.has(ch.id)) {
          seenIds.add(ch.id);
          merged.push(ch);
        }
      }
    }
    return merged;
  }, [importedPlaylists]);

  const allChannels = useMemo<Channel[]>(() => {
    const combined: Channel[] = [];
    const seenIds = new Set<string>();
    for (const ch of catalogChannels) {
      if (!seenIds.has(ch.id)) {
        seenIds.add(ch.id);
        combined.push(ch);
      }
    }
    for (const ch of importedChannels) {
      if (!seenIds.has(ch.id)) {
        seenIds.add(ch.id);
        combined.push(ch);
      }
    }
    return sortChannelsForDisplay(combined, favoriteIds, {
      pinFavorites: playerPrefs.pinFavorites,
    });
  }, [catalogChannels, importedChannels, favoriteIds, playerPrefs.pinFavorites]);

  const facets = useMemo<CatalogFacets>(() => extractFacets(allChannels), [allChannels]);
  const deferredQuery = useDeferredValue(filter.query);

  const filteredChannels = useMemo<Channel[]>(() => {
    const effectiveFilter =
      deferredQuery === filter.query ? filter : { ...filter, query: deferredQuery };
    const matching = filterChannels(allChannels, effectiveFilter, favoriteIds);
    const sorted = sortChannelsForDisplay(matching, favoriteIds, {
      pinFavorites: playerPrefs.pinFavorites,
    });
    return rankChannelsForQuery(sorted, effectiveFilter.query);
  }, [allChannels, filter, deferredQuery, favoriteIds, playerPrefs.pinFavorites]);

  const recommendedChannels = useMemo<Channel[]>(() => {
    if (deferredQuery.trim().length === 0) {
      return [];
    }
    return getRecommendedChannelsForSearch(
      allChannels,
      deferredQuery,
      filteredChannels,
      favoriteIds,
      8,
    );
  }, [allChannels, deferredQuery, filteredChannels, favoriteIds]);

  const activeChannel = useMemo<Channel | null>(() => {
    if (allChannels.length === 0) {
      return null;
    }
    if (activeChannelId) {
      const match = allChannels.find((ch) => ch.id === activeChannelId);
      if (match) {
        return match;
      }
      if (isLoadingCatalog) {
        return null;
      }
    }
    return filteredChannels[0] ?? allChannels[0] ?? null;
  }, [allChannels, activeChannelId, filteredChannels, isLoadingCatalog]);

  useEffect(() => {
    if (!isLoadingCatalog && activeChannel && activeChannel.id !== activeChannelId) {
      setActiveChannelId(activeChannel.id);
      saveLastChannelId(activeChannel.id);
    }
  }, [isLoadingCatalog, activeChannel, activeChannelId]);

  const selectChannel = useCallback((channel: Channel) => {
    setActiveChannelId(channel.id);
    saveLastChannelId(channel.id);
  }, []);

  const selectPrevChannel = useCallback(() => {
    const pool = filteredChannels.length > 0 ? filteredChannels : allChannels;
    if (pool.length === 0) {
      return;
    }
    const currentIdx = activeChannel
      ? pool.findIndex((ch) => ch.id === activeChannel.id)
      : 0;
    const prevIdx =
      currentIdx >= 0 ? (currentIdx - 1 + pool.length) % pool.length : pool.length - 1;
    const prevChannel = pool[prevIdx];
    if (prevChannel) {
      setActiveChannelId(prevChannel.id);
      saveLastChannelId(prevChannel.id);
    }
  }, [filteredChannels, allChannels, activeChannel]);

  const selectNextChannel = useCallback(() => {
    const pool = filteredChannels.length > 0 ? filteredChannels : allChannels;
    if (pool.length === 0) {
      return;
    }
    const currentIdx = activeChannel
      ? pool.findIndex((ch) => ch.id === activeChannel.id)
      : -1;
    const nextIdx = currentIdx >= 0 ? (currentIdx + 1) % pool.length : 0;
    const nextChannel = pool[nextIdx];
    if (nextChannel) {
      setActiveChannelId(nextChannel.id);
      saveLastChannelId(nextChannel.id);
    }
  }, [filteredChannels, allChannels, activeChannel]);

  const toggleFavorite = useCallback(
    (channelId: string) => {
      const targetChannel = allChannels.find((c) => c.id === channelId);
      setFavoriteList((prev) => {
        const exists = prev.includes(channelId);
        const next = exists ? prev.filter((id) => id !== channelId) : [channelId, ...prev];
        saveFavorites(next);
        if (targetChannel) {
          announceStatus(
            exists
              ? `Removed ${targetChannel.name} from favorites`
              : `Saved ${targetChannel.name} to favorites`,
          );
        }
        return next;
      });
    },
    [allChannels, announceStatus],
  );

  const addImportedPlaylist = useCallback(
    (
      input: Omit<ImportedPlaylist, 'id' | 'channelCount' | 'updatedAt'>,
    ): ImportedPlaylist => {
      const id = generatePlaylistId();
      const parsed = parseM3U(input.rawContent, {
        sourceType: 'imported',
        playlistId: id,
      });
      const created: ImportedPlaylist = {
        id,
        name: input.name.trim() || 'Custom Playlist',
        sourceKind: input.sourceKind,
        ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
        rawContent: input.rawContent,
        channelCount: parsed.channels.length,
        updatedAt: new Date().toISOString(),
      };
      setImportedPlaylists((prev) => {
        const next = [created, ...prev];
        savePlaylists(next);
        return next;
      });
      return created;
    },
    [],
  );

  const updateImportedPlaylist = useCallback(
    (
      id: string,
      patch: Partial<Pick<ImportedPlaylist, 'name' | 'rawContent' | 'sourceUrl'>>,
    ) => {
      setImportedPlaylists((prev) => {
        const next = prev.map((pl) => {
          if (pl.id !== id) {
            return pl;
          }
          const nextRawContent =
            patch.rawContent !== undefined ? patch.rawContent : pl.rawContent;
          const nextName =
            patch.name !== undefined
              ? patch.name.trim() || pl.name
              : pl.name;
          const nextSourceUrl =
            patch.sourceUrl !== undefined ? patch.sourceUrl : pl.sourceUrl;
          const parsed = parseM3U(nextRawContent, {
            sourceType: 'imported',
            playlistId: id,
          });
          return {
            ...pl,
            name: nextName,
            rawContent: nextRawContent,
            ...(nextSourceUrl ? { sourceUrl: nextSourceUrl } : {}),
            channelCount: parsed.channels.length,
            updatedAt: new Date().toISOString(),
          };
        });
        savePlaylists(next);
        return next;
      });
    },
    [],
  );

  const removeImportedPlaylist = useCallback((id: string) => {
    setImportedPlaylists((prev) => {
      const next = prev.filter((pl) => pl.id !== id);
      savePlaylists(next);
      return next;
    });
  }, []);

  const updatePlayerPrefs = useCallback((patch: Partial<PlayerPrefs>) => {
    setPlayerPrefs((prev) => {
      const next: PlayerPrefs = {
        volume:
          patch.volume !== undefined ? clampVolume(patch.volume) : prev.volume,
        muted: patch.muted !== undefined ? patch.muted : prev.muted,
        theater: patch.theater !== undefined ? patch.theater : prev.theater,
        useProxy: patch.useProxy !== undefined ? patch.useProxy : prev.useProxy,
        pinFavorites:
          patch.pinFavorites !== undefined ? patch.pinFavorites : prev.pinFavorites,
      };
      savePlayerPrefs(next);
      return next;
    });
  }, []);

  return {
    catalogMeta,
    isLoadingCatalog,
    catalogError,
    allChannels,
    filteredChannels,
    recommendedChannels,
    facets,
    filter,
    setFilter,
    favoriteIds,
    toggleFavorite,
    activeChannel,
    selectChannel,
    selectPrevChannel,
    selectNextChannel,
    importedPlaylists,
    addImportedPlaylist,
    updateImportedPlaylist,
    removeImportedPlaylist,
    playerPrefs,
    updatePlayerPrefs,
    streamHealthByUrl,
    recordStreamHealth,
    statusMessage,
    retryCatalogLoad,
  };
}

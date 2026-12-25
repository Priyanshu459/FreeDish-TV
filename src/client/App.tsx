import { useCallback, useMemo, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import type { CatalogFilterState, ScopeTab } from '../shared/types.js';
import {
  filterChannels,
  rankChannelsForQuery,
  sortChannelsForDisplay,
} from '../shared/catalogFilter.js';
import { useAppState } from './state/useAppState.js';
import { HeaderBar } from './components/HeaderBar.js';
import { VideoPlayer } from './components/VideoPlayer.js';
import { ChannelGuide } from './components/ChannelGuide.js';
import { PlaylistImportDialog } from './components/PlaylistImportDialog.js';
import { ShortcutsDialog } from './components/ShortcutsDialog.js';

export function App() {
  const {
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
  } = useAppState();

  const [importDialogOpen, setImportDialogOpen] = useState<boolean>(false);
  const [shortcutsDialogOpen, setShortcutsDialogOpen] = useState<boolean>(false);

  const scopeCounts = useMemo<Record<ScopeTab, number>>(() => {
    let freedish = 0;
    let international = 0;
    let favorites = 0;
    let imported = 0;

    for (const channel of allChannels) {
      if (channel.sourceType === 'freedish') {
        freedish += 1;
      } else if (channel.sourceType === 'international') {
        international += 1;
      } else if (channel.sourceType === 'imported') {
        imported += 1;
      }
      if (favoriteIds.has(channel.id)) {
        favorites += 1;
      }
    }

    return {
      all: allChannels.length,
      freedish,
      international,
      favorites,
      imported,
    };
  }, [allChannels, favoriteIds]);

  const handleScopeChange = useCallback(
    (scope: ScopeTab) => {
      setFilter((prev) => ({ ...prev, scope }));
    },
    [setFilter],
  );

  const handleQueryChange = useCallback(
    (query: string) => {
      setFilter((prev) => ({ ...prev, query }));
    },
    [setFilter],
  );

  const handleFilterChange = useCallback(
    (patch: Partial<CatalogFilterState>) => {
      setFilter((prev) => ({ ...prev, ...patch }));
    },
    [setFilter],
  );

  const handleResetFilters = useCallback(() => {
    setFilter({
      query: '',
      scope: 'all',
      category: 'ALL',
      country: 'ALL',
      language: 'ALL',
    });
  }, [setFilter]);

  const handleOpenImport = useCallback(() => {
    setImportDialogOpen(true);
  }, []);

  const handleCloseImport = useCallback(() => {
    setImportDialogOpen(false);
  }, []);

  const handleOpenShortcuts = useCallback(() => {
    setShortcutsDialogOpen(true);
  }, []);

  const handleCloseShortcuts = useCallback(() => {
    setShortcutsDialogOpen(false);
  }, []);

  const handlePlayFirstMatch = useCallback(() => {
    const matching = filterChannels(allChannels, filter, favoriteIds);
    const sorted = sortChannelsForDisplay(matching, favoriteIds, {
      pinFavorites: playerPrefs.pinFavorites,
    });
    const ranked = rankChannelsForQuery(sorted, filter.query);
    if (ranked[0]) {
      selectChannel(ranked[0]);
    }
  }, [allChannels, filter, favoriteIds, playerPrefs.pinFavorites, selectChannel]);

  const handleTogglePinFavorites = useCallback(() => {
    updatePlayerPrefs({ pinFavorites: !playerPrefs.pinFavorites });
  }, [playerPrefs.pinFavorites, updatePlayerPrefs]);

  const handleSwitchToImported = useCallback(() => {
    setFilter((prev) => ({
      ...prev,
      scope: 'imported',
      category: 'ALL',
      country: 'ALL',
      language: 'ALL',
    }));
  }, [setFilter]);

  return (
    <div
      className="app-shell"
      data-theater={playerPrefs.theater ? 'true' : 'false'}
    >
      <a href="#main-stage" className="skip-link visually-hidden">
        Skip to video player
      </a>

      <HeaderBar
        scope={filter.scope}
        onScopeChange={handleScopeChange}
        query={filter.query}
        onQueryChange={handleQueryChange}
        onPlayFirstMatch={handlePlayFirstMatch}
        matchSuggestions={filteredChannels.slice(0, 4)}
        recommendedSuggestions={recommendedChannels.slice(0, 6)}
        favoriteIds={favoriteIds}
        onSelectChannel={selectChannel}
        onToggleFavorite={toggleFavorite}
        counts={scopeCounts}
        onOpenImport={handleOpenImport}
        onOpenShortcuts={handleOpenShortcuts}
      />

      <main
        id="main-stage"
        className="workspace-main"
        data-theater={playerPrefs.theater ? 'true' : 'false'}
      >
        <div className="player-stage-column">
          {catalogError ? (
            <div role="alert" className="dialog-alert">
              <AlertCircle size={18} aria-hidden="true" />
              <span style={{ flex: '1 1 auto' }}>
                Channel catalog failed to load: {catalogError}
              </span>
              <button
                type="button"
                className="btn-secondary"
                onClick={retryCatalogLoad}
              >
                <RefreshCw size={14} aria-hidden="true" />
                <span>Retry Catalog</span>
              </button>
            </div>
          ) : null}

          <VideoPlayer
            channel={activeChannel}
            isFavorite={activeChannel ? favoriteIds.has(activeChannel.id) : false}
            prefs={playerPrefs}
            onUpdatePrefs={updatePlayerPrefs}
            onToggleFavorite={toggleFavorite}
            onStreamHealth={recordStreamHealth}
            onPrevChannel={selectPrevChannel}
            onNextChannel={selectNextChannel}
            onOpenShortcuts={handleOpenShortcuts}
          />
        </div>

        <div className="guide-column">
          <ChannelGuide
            channels={filteredChannels}
            recommendedChannels={recommendedChannels}
            activeChannelId={activeChannel?.id ?? null}
            favoriteIds={favoriteIds}
            pinFavorites={playerPrefs.pinFavorites}
            onTogglePinFavorites={handleTogglePinFavorites}
            streamHealthByUrl={streamHealthByUrl}
            filter={filter}
            facets={facets}
            isLoading={isLoadingCatalog}
            onSelectChannel={selectChannel}
            onToggleFavorite={toggleFavorite}
            onFilterChange={handleFilterChange}
            onResetFilters={handleResetFilters}
            onOpenImport={handleOpenImport}
          />
        </div>
      </main>

      <div className="status-toast-region" aria-live="polite" aria-atomic="true">
        {statusMessage ? (
          <div className="status-toast">{statusMessage}</div>
        ) : null}
      </div>

      <PlaylistImportDialog
        open={importDialogOpen}
        onClose={handleCloseImport}
        playlists={importedPlaylists}
        onAddPlaylist={addImportedPlaylist}
        onUpdatePlaylist={updateImportedPlaylist}
        onRemovePlaylist={removeImportedPlaylist}
        onSwitchToImported={handleSwitchToImported}
      />

      <ShortcutsDialog
        open={shortcutsDialogOpen}
        onClose={handleCloseShortcuts}
      />
    </div>
  );
}

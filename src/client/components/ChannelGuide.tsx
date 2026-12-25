import { useEffect, useRef, useState } from 'react';
import { Pin } from 'lucide-react';
import type {
  CatalogFacets,
  CatalogFilterState,
  Channel,
  StreamHealthStatus,
} from '../../shared/types.js';
import { ChannelCard } from './ChannelCard.js';
import { FilterToolbar } from './FilterToolbar.js';
import { formatChannelCount } from './playerHelpers.js';

const BATCH_SIZE = 80;

export interface ChannelGuideProps {
  channels: Channel[];
  recommendedChannels?: Channel[];
  activeChannelId: string | null;
  favoriteIds: ReadonlySet<string>;
  pinFavorites?: boolean;
  onTogglePinFavorites?: () => void;
  streamHealthByUrl?: Readonly<Record<string, StreamHealthStatus>>;
  filter: CatalogFilterState;
  facets: CatalogFacets;
  isLoading: boolean;
  onSelectChannel: (c: Channel) => void;
  onToggleFavorite: (id: string) => void;
  onFilterChange: (patch: Partial<CatalogFilterState>) => void;
  onResetFilters: () => void;
  onOpenImport: () => void;
}

export function ChannelGuide({
  channels,
  recommendedChannels = [],
  activeChannelId,
  favoriteIds,
  pinFavorites = false,
  onTogglePinFavorites,
  streamHealthByUrl = {},
  filter,
  facets,
  isLoading,
  onSelectChannel,
  onToggleFavorite,
  onFilterChange,
  onResetFilters,
  onOpenImport,
}: ChannelGuideProps) {
  const [visibleCount, setVisibleCount] = useState<number>(BATCH_SIZE);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLLIElement | null>(null);

  // Reset progressive batch window whenever filter criteria change
  useEffect(() => {
    setVisibleCount(BATCH_SIZE);
  }, [filter.query, filter.scope, filter.category, filter.country, filter.language]);

  const hasMore = visibleCount < channels.length;
  const visibleChannels = hasMore ? channels.slice(0, visibleCount) : channels;

  // Automatically load more rows as the viewer scrolls near the end
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const scrollEl = scrollAreaRef.current;
    if (!hasMore || !sentinel || typeof IntersectionObserver === 'undefined') {
      return undefined;
    }
    const isScrollableList =
      scrollEl !== null &&
      getComputedStyle(scrollEl).overflowY === 'auto' &&
      scrollEl.scrollHeight > scrollEl.clientHeight;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((prev) => Math.min(channels.length, prev + BATCH_SIZE));
        }
      },
      { root: isScrollableList ? scrollEl : null, rootMargin: '200px' },
    );
    observer.observe(sentinel);
    return () => {
      observer.disconnect();
    };
  }, [hasMore, channels.length, visibleCount]);

  const trimmedQuery = filter.query.trim();
  const recommendationsSection =
    trimmedQuery.length > 0 && recommendedChannels.length > 0 ? (
      <section
        className="guide-recommendations"
        aria-label="Recommended channels"
      >
        <div className="guide-recommendations-header">
          <h3 className="guide-recommendations-title">
            Related to &ldquo;{trimmedQuery}&rdquo;
          </h3>
          <span className="guide-count-text">
            {formatChannelCount(recommendedChannels.length)}
          </span>
        </div>
        <ul className="channel-list guide-recommendations-list">
          {recommendedChannels.map((channel) => (
            <ChannelCard
              key={channel.id}
              channel={channel}
              isActive={channel.id === activeChannelId}
              isFavorite={favoriteIds.has(channel.id)}
              healthStatus={streamHealthByUrl[channel.url]}
              highlightQuery={filter.query}
              onSelect={onSelectChannel}
              onToggleFavorite={onToggleFavorite}
            />
          ))}
        </ul>
      </section>
    ) : null;

  const hasQueryOrFacet =
    filter.query.trim().length > 0 ||
    filter.category !== 'ALL' ||
    filter.country !== 'ALL' ||
    filter.language !== 'ALL';

  return (
    <aside className="channel-guide" aria-label="Channel guide">
      <div className="guide-header">
        <div className="guide-header-left">
          <h2 className="guide-heading">Channels</h2>
          <span className="guide-count-text">
            {formatChannelCount(channels.length)}
          </span>
        </div>
        {onTogglePinFavorites ? (
          <button
            type="button"
            className="guide-pin-fav-btn"
            aria-pressed={pinFavorites}
            aria-label="Pin favorites first"
            onClick={onTogglePinFavorites}
            title="Show saved favorite channels at the top"
          >
            <Pin size={13} aria-hidden="true" />
            <span>Pin favorites</span>
          </button>
        ) : null}
      </div>

      <FilterToolbar
        filter={filter}
        facets={facets}
        totalShown={channels.length}
        onChange={onFilterChange}
        onReset={onResetFilters}
      />

      {isLoading && channels.length === 0 ? (
        <div
          className="guide-skeleton-list"
          aria-busy="true"
          aria-label="Loading channel guide"
        >
          <div className="guide-skeleton-card" />
          <div className="guide-skeleton-card" />
          <div className="guide-skeleton-card" />
          <div className="guide-skeleton-card" />
          <div className="guide-skeleton-card" />
        </div>
      ) : channels.length === 0 ? (
        <div ref={scrollAreaRef} className="guide-scroll-area">
          <div className="guide-empty">
            {filter.scope === 'imported' && !hasQueryOrFacet ? (
              <>
                <h3 className="guide-empty-title">No imported playlists yet</h3>
                <p className="guide-empty-copy">
                  Add a playlist URL, upload an M3U file, or paste stream entries to watch custom channels.
                </p>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={onOpenImport}
                >
                  Import M3U Playlist
                </button>
              </>
            ) : filter.scope === 'favorites' && !hasQueryOrFacet ? (
              <>
                <h3 className="guide-empty-title">No saved channels yet</h3>
                <p className="guide-empty-copy">
                  Click the star beside any channel to keep it close here.
                </p>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => onFilterChange({ scope: 'all' })}
                >
                  Browse All Channels
                </button>
              </>
            ) : (
              <>
                <h3 className="guide-empty-title">No channels match</h3>
                <p className="guide-empty-copy">
                  Try a different search term or clear the active filters.
                </p>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={onResetFilters}
                >
                  Reset Filters
                </button>
              </>
            )}
          </div>

          {recommendationsSection}
        </div>
      ) : (
        <div ref={scrollAreaRef} className="guide-scroll-area">
          <ul className="channel-list">
            {visibleChannels.map((channel) => (
              <ChannelCard
                key={channel.id}
                channel={channel}
                isActive={channel.id === activeChannelId}
                isFavorite={favoriteIds.has(channel.id)}
                healthStatus={streamHealthByUrl[channel.url]}
                highlightQuery={filter.query}
                onSelect={onSelectChannel}
                onToggleFavorite={onToggleFavorite}
              />
            ))}

            {hasMore ? (
              <li ref={sentinelRef} className="guide-load-more">
                <button
                  type="button"
                  className="btn-secondary guide-load-more-btn"
                  onClick={() =>
                    setVisibleCount((prev) => Math.min(channels.length, prev + BATCH_SIZE))
                  }
                >
                  Show more ({formatChannelCount(channels.length - visibleCount)} remaining)
                </button>
              </li>
            ) : null}
          </ul>

          {recommendationsSection}
        </div>
      )}
    </aside>
  );
}

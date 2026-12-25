import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Keyboard, ListPlus, Search, Star, X } from 'lucide-react';
import type { Channel, ScopeTab } from '../../shared/types.js';
import { formatChannelCount, splitMatchSegments } from './playerHelpers.js';

export interface HeaderBarProps {
  scope: ScopeTab;
  onScopeChange: (s: ScopeTab) => void;
  query: string;
  onQueryChange: (q: string) => void;
  onPlayFirstMatch?: () => void;
  matchSuggestions?: Channel[];
  recommendedSuggestions?: Channel[];
  favoriteIds?: ReadonlySet<string>;
  onSelectChannel?: (channel: Channel) => void;
  onToggleFavorite?: (channelId: string) => void;
  counts: Record<ScopeTab, number>;
  onOpenImport: () => void;
  onOpenShortcuts: () => void;
}

const SCOPE_TABS: ReadonlyArray<{ id: ScopeTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'freedish', label: 'Indian Free Dish' },
  { id: 'international', label: 'International' },
  { id: 'favorites', label: 'Favorites' },
  { id: 'imported', label: 'Imported' },
];

function computeMiniMonogram(name: string): string {
  const words = name
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return 'TV';
}

interface SuggestionEntry {
  channel: Channel;
  kind: 'match' | 'related';
}

export function HeaderBar({
  scope,
  onScopeChange,
  query,
  onQueryChange,
  onPlayFirstMatch,
  matchSuggestions = [],
  recommendedSuggestions = [],
  favoriteIds,
  onSelectChannel,
  onToggleFavorite,
  counts,
  onOpenImport,
  onOpenShortcuts,
}: HeaderBarProps) {
  const searchId = useId();
  const listboxId = useId();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const comboboxRef = useRef<HTMLDivElement | null>(null);
  const [dropdownOpen, setDropdownOpen] = useState<boolean>(false);
  const [activeIndex, setActiveIndex] = useState<number>(-1);

  const suggestions = useMemo<SuggestionEntry[]>(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      return [];
    }
    const entries: SuggestionEntry[] = [];
    const seen = new Set<string>();
    for (const ch of matchSuggestions.slice(0, 4)) {
      if (!seen.has(ch.id)) {
        seen.add(ch.id);
        entries.push({ channel: ch, kind: 'match' });
      }
    }
    for (const ch of recommendedSuggestions.slice(0, 6)) {
      if (!seen.has(ch.id)) {
        seen.add(ch.id);
        entries.push({ channel: ch, kind: 'related' });
      }
    }
    return entries;
  }, [query, matchSuggestions, recommendedSuggestions]);

  const showPopover =
    dropdownOpen && query.trim().length > 0 && suggestions.length > 0;

  useEffect(() => {
    setActiveIndex(-1);
  }, [query]);

  // Close popover when clicking outside the combobox wrapper
  useEffect(() => {
    if (!dropdownOpen) {
      return undefined;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (
        comboboxRef.current &&
        event.target instanceof Node &&
        !comboboxRef.current.contains(event.target)
      ) {
        setDropdownOpen(false);
        setActiveIndex(-1);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [dropdownOpen]);

  // Global `/` and `Ctrl+K` / `Cmd+K` shortcut to focus real-time channel search
  useEffect(() => {
    const handleGlobalKey = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) {
        return;
      }
      const isCmdK =
        (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k';
      const target = event.target;
      const inEditable =
        target instanceof Element &&
        target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]');

      if (isCmdK) {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (
        event.key === '/' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !inEditable
      ) {
        event.preventDefault();
        window.requestAnimationFrame(() => {
          searchInputRef.current?.focus();
        });
      }
    };

    window.addEventListener('keydown', handleGlobalKey);
    return () => {
      window.removeEventListener('keydown', handleGlobalKey);
    };
  }, []);

  const handleSelectSuggestion = (channel: Channel) => {
    onSelectChannel?.(channel);
    setDropdownOpen(false);
    setActiveIndex(-1);
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' && suggestions.length > 0) {
      event.preventDefault();
      setDropdownOpen(true);
      setActiveIndex((prev) => (prev + 1) % suggestions.length);
      return;
    }
    if (event.key === 'ArrowUp' && suggestions.length > 0) {
      event.preventDefault();
      setDropdownOpen(true);
      setActiveIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
      return;
    }
    if (event.key === 'Escape') {
      setDropdownOpen(false);
      setActiveIndex(-1);
      if (query.length > 0) {
        event.preventDefault();
        onQueryChange('');
      } else {
        event.currentTarget.blur();
      }
      return;
    }
    if (event.key === 'Enter' && query.trim().length > 0) {
      event.preventDefault();
      if (activeIndex >= 0 && suggestions[activeIndex] && onSelectChannel) {
        handleSelectSuggestion(suggestions[activeIndex].channel);
        return;
      }
      if (onPlayFirstMatch) {
        setDropdownOpen(false);
        setActiveIndex(-1);
        onPlayFirstMatch();
      }
    }
  };

  return (
    <header className="header-bar">
      <div className="header-inner">
        <div className="brand-block">
          <div className="brand-mark" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <rect
                x="3"
                y="6"
                width="18"
                height="13"
                rx="2.5"
                stroke="currentColor"
                strokeWidth="1.8"
              />
              <path
                d="M8.5 3.5L12 6l3.5-2.5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="12" cy="12.5" r="2.2" fill="currentColor" />
            </svg>
          </div>
          <div className="brand-titles">
            <h1 className="brand-title">FreeDish TV</h1>
            <span className="brand-subtitle">India &amp; World Live</span>
          </div>
        </div>

        <nav className="scope-nav" aria-label="Channel collections">
          {SCOPE_TABS.map((tab) => {
            const isActive = scope === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                className="scope-tab"
                aria-pressed={isActive}
                onClick={() => onScopeChange(tab.id)}
              >
                <span>{tab.label}</span>
                {counts[tab.id] > 0 || tab.id === 'all' ? (
                  <span className="scope-count">{formatChannelCount(counts[tab.id])}</span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="header-utilities">
          <div
            ref={comboboxRef}
            className="search-combobox-wrap"
            onBlur={(event) => {
              const next = event.relatedTarget;
              if (!(next instanceof Node) || !comboboxRef.current?.contains(next)) {
                setDropdownOpen(false);
                setActiveIndex(-1);
              }
            }}
          >
            <div className="search-field">
              <label htmlFor={searchId} className="visually-hidden">
                Search channels
              </label>
              <Search size={15} className="search-icon" aria-hidden="true" />
              <input
                ref={searchInputRef}
                id={searchId}
                type="search"
                className="search-input"
                value={query}
                aria-controls={showPopover ? listboxId : undefined}
                aria-autocomplete="list"
                onFocus={() => {
                  if (query.trim().length > 0) {
                    setDropdownOpen(true);
                  }
                }}
                onChange={(event) => {
                  onQueryChange(event.target.value);
                  setDropdownOpen(event.target.value.trim().length > 0);
                }}
                onKeyDown={handleSearchKeyDown}
                placeholder="Search channels…"
                autoComplete="off"
                spellCheck={false}
              />
              {query.length > 0 ? (
                <button
                  type="button"
                  className="search-clear-btn"
                  aria-label="Clear search"
                  onClick={() => {
                    onQueryChange('');
                    setDropdownOpen(false);
                    setActiveIndex(-1);
                    searchInputRef.current?.focus();
                  }}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              ) : (
                <kbd className="search-kbd-hint" aria-hidden="true">
                  /
                </kbd>
              )}
            </div>

            {showPopover ? (
              <div
                id={listboxId}
                className="search-suggestions-popover"
                role="listbox"
                aria-label="Search suggestions"
              >
                {suggestions.map((entry, idx) => {
                  const { channel, kind } = entry;
                  const isFav = favoriteIds?.has(channel.id) ?? false;
                  const isHighlighted = idx === activeIndex;
                  const nameSegments = splitMatchSegments(channel.name, query);
                  const meta = [
                    channel.country,
                    channel.language,
                    channel.qualityBadge ?? channel.categories[0] ?? null,
                  ]
                    .filter(Boolean)
                    .join(' · ');

                  return (
                    <div
                      key={`${kind}-${channel.id}`}
                      className="search-suggestion-item"
                      data-kind={kind}
                      data-highlighted={isHighlighted ? 'true' : 'false'}
                      role="option"
                      aria-selected={isHighlighted}
                    >
                      <button
                        type="button"
                        className="search-suggestion-main"
                        onClick={() => handleSelectSuggestion(channel)}
                      >
                        <span className="suggestion-monogram" aria-hidden="true">
                          {computeMiniMonogram(channel.name)}
                        </span>
                        <span className="suggestion-text">
                          <span className="suggestion-name-row">
                            <span className="suggestion-name">
                              {nameSegments.map((seg, segIdx) =>
                                seg.match ? (
                                  <mark key={segIdx} className="search-match-mark">
                                    {seg.text}
                                  </mark>
                                ) : (
                                  <span key={segIdx}>{seg.text}</span>
                                ),
                              )}
                            </span>
                            {kind === 'related' ? (
                              <span className="suggestion-badge-related">Related</span>
                            ) : null}
                          </span>
                          <span className="suggestion-meta">{meta}</span>
                        </span>
                      </button>

                      {onToggleFavorite ? (
                        <button
                          type="button"
                          className="suggestion-fav-btn"
                          aria-pressed={isFav}
                          aria-label={
                            isFav
                              ? `Remove ${channel.name} from favorites`
                              : `Add ${channel.name} to favorites`
                          }
                          onClick={(event) => {
                            event.stopPropagation();
                            onToggleFavorite(channel.id);
                          }}
                        >
                          <Star
                            size={14}
                            aria-hidden="true"
                            fill={isFav ? 'currentColor' : 'none'}
                          />
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>

          <button
            type="button"
            className="btn-primary"
            onClick={onOpenImport}
          >
            <ListPlus size={15} aria-hidden="true" />
            <span>Import M3U</span>
          </button>

          <button
            type="button"
            className="btn-ghost btn-icon-only"
            aria-label="Keyboard shortcuts"
            onClick={onOpenShortcuts}
          >
            <Keyboard size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </header>
  );
}

import { useId } from 'react';
import type { CatalogFacets, CatalogFilterState } from '../../shared/types.js';

import { formatChannelCount } from './playerHelpers.js';

export interface FilterToolbarProps {
  filter: CatalogFilterState;
  facets: CatalogFacets;
  totalShown: number;
  onChange: (patch: Partial<CatalogFilterState>) => void;
  onReset: () => void;
}

export function FilterToolbar({
  filter,
  facets,
  totalShown,
  onChange,
  onReset,
}: FilterToolbarProps) {
  const categoryId = useId();
  const countryId = useId();
  const languageId = useId();

  const hasActiveFilter =
    filter.category !== 'ALL' ||
    filter.country !== 'ALL' ||
    filter.language !== 'ALL' ||
    filter.query.trim().length > 0 ||
    filter.scope !== 'all';

  return (
    <div className="filter-toolbar">
      <div className="filter-selects">
        <div className="filter-field">
          <label htmlFor={categoryId} className="filter-label">
            Category
          </label>
          <select
            id={categoryId}
            className="filter-select"
            value={filter.category}
            onChange={(event) => onChange({ category: event.target.value })}
          >
            <option value="ALL">All Categories</option>
            {facets.categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
        </div>

        <div className="filter-field">
          <label htmlFor={countryId} className="filter-label">
            Country
          </label>
          <select
            id={countryId}
            className="filter-select"
            value={filter.country}
            onChange={(event) => onChange({ country: event.target.value })}
          >
            <option value="ALL">All Countries</option>
            {facets.countries.map((country) => (
              <option key={country} value={country}>
                {country}
              </option>
            ))}
          </select>
        </div>

        <div className="filter-field">
          <label htmlFor={languageId} className="filter-label">
            Language
          </label>
          <select
            id={languageId}
            className="filter-select"
            value={filter.language}
            onChange={(event) => onChange({ language: event.target.value })}
          >
            <option value="ALL">All Languages</option>
            {facets.languages.map((lang) => (
              <option key={lang} value={lang}>
                {lang}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="filter-footer">
        <span className="filter-shown-count">
          {formatChannelCount(totalShown)} {totalShown === 1 ? 'channel' : 'channels'}
        </span>
        {hasActiveFilter ? (
          <button
            type="button"
            className="filter-reset-btn"
            onClick={onReset}
          >
            Reset Filters
          </button>
        ) : null}
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';

import type { CategoryNode, ProductSort } from './api.ts';

// The search page's filters (FR-2.3 browse by category, FR-2.4 combined
// filters, FR-2.10 sort). They map one to one onto PCAT-EXT-01's parameters;
// the service does the filtering, so paging stays right.

export interface FilterState {
  category?: string;
  priceMin?: string;
  priceMax?: string;
  brand?: string;
  sort?: ProductSort;
}

/** How many filters are on (sort isn't a filter). */
export function activeFilterCount(f: FilterState): number {
  return [f.category, f.priceMin || f.priceMax, f.brand].filter(Boolean).length;
}

/** Quick price ranges, in dollars; tuned to a grocery catalog. */
export const PRICE_RANGES: readonly { label: string; min?: string; max?: string }[] = [
  { label: 'Under $2', max: '1.99' },
  { label: '$2 – $4', min: '2', max: '3.99' },
  { label: '$4 – $6', min: '4', max: '5.99' },
  { label: '$6 & up', min: '6' },
];

// What PCAT-EXT-01 accepts: a non-negative decimal with up to two places.
const PRICE = /^\d+(\.\d{1,2})?$/;

/** A problem with the typed price bounds, or undefined if they're usable. */
export function priceProblem(min: string, max: string): string | undefined {
  if (min && !PRICE.test(min)) return 'Enter the minimum as a price, e.g. 2 or 2.50.';
  if (max && !PRICE.test(max)) return 'Enter the maximum as a price, e.g. 5 or 5.99.';
  if (min && max && Number(min) > Number(max)) return 'The minimum must not be more than the maximum.';
  return undefined;
}

/** "Under $2", or "$2.50 – $5" for a typed range. */
export function priceLabel(min?: string, max?: string): string {
  const preset = PRICE_RANGES.find((r) => r.min === min && r.max === max);
  if (preset) return preset.label;
  if (min && max) return `$${min} – $${max}`;
  return min ? `$${min} & up` : `Up to $${max}`;
}

export function FilterPanel({
  filters,
  onChange,
  categories,
  brands,
  onReset,
  canReset,
}: {
  filters: FilterState;
  onChange: (next: FilterState) => void;
  /** Back to every product: clears every filter, the sort order, and the search. */
  onReset: () => void;
  /** Whether a filter, sort order, or search is on. */
  canReset: boolean;
  /** The category tree; undefined while loading or when there is none. */
  categories: CategoryNode[] | undefined;
  brands: string[];
}) {
  // The typed price bounds apply on "Apply" (or Enter), not on every keystroke.
  const [min, setMin] = useState(filters.priceMin ?? '');
  const [max, setMax] = useState(filters.priceMax ?? '');
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    setMin(filters.priceMin ?? '');
    setMax(filters.priceMax ?? '');
    setProblem(undefined);
  }, [filters.priceMin, filters.priceMax]);

  // Typed price bounds count too, even before "Apply".
  const resettable = canReset || Boolean(min.trim() || max.trim());

  function reset() {
    setMin('');
    setMax('');
    setProblem(undefined);
    onReset();
  }

  function set(patch: Partial<FilterState>) {
    onChange({ ...filters, ...patch });
  }

  function applyPrice(event: FormEvent) {
    event.preventDefault();
    const lo = min.trim();
    const hi = max.trim();
    const issue = priceProblem(lo, hi);
    setProblem(issue);
    if (!issue) set({ priceMin: lo || undefined, priceMax: hi || undefined });
  }

  return (
    <div className="filters">
      <div className="filters-head">
        <p className="filters-title">Filters</p>
        <button type="button" className="reset" disabled={!resettable} onClick={reset}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 3-6.7" />
            <path d="M3 4v5h5" />
          </svg>
          Reset filters
        </button>
      </div>
      {categories && categories.length > 0 && (
        <fieldset className="filter-group">
          <legend>Category</legend>
          <CategoryOption id={undefined} name="All categories" filters={filters} set={set} />
          <ul className="category-tree">
            {categories.map((c) => (
              <li key={c.id}>
                <CategoryOption id={c.id} name={c.name} filters={filters} set={set} />
                {c.children.length > 0 && (
                  <ul>
                    {c.children.map((child) => (
                      <li key={child.id}>
                        <CategoryOption id={child.id} name={child.name} filters={filters} set={set} />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </fieldset>
      )}

      <fieldset className="filter-group">
        <legend>Price</legend>
        <div className="price-presets">
          {PRICE_RANGES.map((r) => {
            const on = filters.priceMin === r.min && filters.priceMax === r.max;
            return (
              <button
                key={r.label}
                type="button"
                className={on ? 'chip on' : 'chip'}
                aria-pressed={on}
                onClick={() =>
                  set(on ? { priceMin: undefined, priceMax: undefined } : { priceMin: r.min, priceMax: r.max })
                }
              >
                {r.label}
              </button>
            );
          })}
        </div>
        <form className="price-range" onSubmit={applyPrice} noValidate>
          <label>
            <span className="visually-hidden">Minimum price</span>
            <input
              inputMode="decimal"
              placeholder="$ Min"
              aria-label="Minimum price"
              aria-invalid={problem ? true : undefined}
              value={min}
              onChange={(e) => setMin(e.target.value)}
            />
          </label>
          <span aria-hidden="true">–</span>
          <label>
            <span className="visually-hidden">Maximum price</span>
            <input
              inputMode="decimal"
              placeholder="$ Max"
              aria-label="Maximum price"
              aria-invalid={problem ? true : undefined}
              value={max}
              onChange={(e) => setMax(e.target.value)}
            />
          </label>
          <button type="submit" className="secondary">
            Apply
          </button>
        </form>
        {problem && (
          <p className="field-error" role="alert">
            {problem}
          </p>
        )}
      </fieldset>

      {brands.length > 0 && (
        <div className="filter-group">
          <label className="field-label" htmlFor="filter-brand">
            Brand
          </label>
          <select
            id="filter-brand"
            value={filters.brand ?? ''}
            onChange={(e) => set({ brand: e.target.value || undefined })}
          >
            <option value="">All brands</option>
            {brands.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}

function CategoryOption({
  id,
  name,
  filters,
  set,
}: {
  id: string | undefined;
  name: string;
  filters: FilterState;
  set: (patch: Partial<FilterState>) => void;
}) {
  return (
    <label className="category-option">
      <input type="radio" name="category" checked={filters.category === id} onChange={() => set({ category: id })} />
      <span>{name}</span>
    </label>
  );
}

/** The sort menu. Its first entry is the service's default for the search. */
export function SortSelect({
  sort,
  hasQuery,
  onChange,
}: {
  sort: ProductSort | undefined;
  hasQuery: boolean;
  onChange: (sort: ProductSort | undefined) => void;
}) {
  // Without a query the default is name A to Z, and "relevance" isn't allowed.
  const options: { value: ProductSort | ''; label: string }[] = hasQuery
    ? [
        { value: '', label: 'Best match' },
        { value: 'price_asc', label: 'Price: low to high' },
        { value: 'price_desc', label: 'Price: high to low' },
        { value: 'name_asc', label: 'Name: A to Z' },
        { value: 'name_desc', label: 'Name: Z to A' },
      ]
    : [
        { value: '', label: 'Name: A to Z' },
        { value: 'name_desc', label: 'Name: Z to A' },
        { value: 'price_asc', label: 'Price: low to high' },
        { value: 'price_desc', label: 'Price: high to low' },
      ];
  const value = !hasQuery && sort === 'name_asc' ? '' : (sort ?? '');
  return (
    <label className="sort">
      <span>Sort by</span>
      <select value={value} onChange={(e) => onChange((e.target.value || undefined) as ProductSort | undefined)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The filters that are on, each removable, plus "Clear all". */
export function ActiveFilters({
  filters,
  categoryName,
  onChange,
  onReset,
  canReset,
}: {
  filters: FilterState;
  categoryName: (id: string) => string | undefined;
  onChange: (next: FilterState) => void;
  onReset: () => void;
  /** Whether a filter, sort order, or search is on. */
  canReset: boolean;
}) {
  const chips: { label: string; clear: Partial<FilterState> }[] = [];
  if (filters.category) {
    chips.push({ label: categoryName(filters.category) ?? 'Category', clear: { category: undefined } });
  }
  if (filters.priceMin || filters.priceMax) {
    chips.push({
      label: priceLabel(filters.priceMin, filters.priceMax),
      clear: { priceMin: undefined, priceMax: undefined },
    });
  }
  if (filters.brand) chips.push({ label: filters.brand, clear: { brand: undefined } });
  if (chips.length === 0) return null;

  return (
    <div className="active-filters" aria-label="Active filters">
      {chips.map((c) => (
        <button
          key={c.label}
          type="button"
          className="chip on"
          aria-label={`Remove filter: ${c.label}`}
          onClick={() => onChange({ ...filters, ...c.clear })}
        >
          {c.label} <span aria-hidden="true">×</span>
        </button>
      ))}
      {canReset && (
        <button type="button" className="link" onClick={onReset}>
          Clear all
        </button>
      )}
    </div>
  );
}

// --- Category names typed into the search box ------------------------------------

/** Lower case, single spaces, and singular, so "Fruits", "fruit " and "FRUIT" agree. */
function normalizeWord(text: string): string {
  const s = text.trim().toLowerCase().replace(/\s+/g, ' ');
  if (s.endsWith('ies')) return `${s.slice(0, -3)}y`;
  if (s.endsWith('s') && !s.endsWith('ss')) return s.slice(0, -1);
  return s;
}

/**
 * The category whose name the search text is, if any (case, spacing, and
 * singular/plural ignored): "cheese" is the Cheese category, "fruit" is
 * Fruits. The Product Search Service matches a query against product names
 * and descriptions only, so the page turns a category name into a category
 * search instead.
 */
export function matchCategory(tree: CategoryNode[] | undefined, text: string): CategoryNode | undefined {
  const wanted = normalizeWord(text);
  if (!wanted) return undefined;
  const walk = (nodes: CategoryNode[]): CategoryNode | undefined => {
    for (const n of nodes) {
      if (normalizeWord(n.name) === wanted) return n;
      const found = walk(n.children);
      if (found) return found;
    }
    return undefined;
  };
  return walk(tree ?? []);
}

/** Lower case with spaces and punctuation removed, so "City Bakery" is "CityBakery". */
function squash(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * The brand whose name the search text is, if any (case, spaces and
 * punctuation ignored): "oatly" is Oatly, "city bakery" is CityBakery. The
 * Product Search Service doesn't match a query against brands, so the page
 * turns a brand name into a brand filter instead.
 */
export function matchBrand(brands: readonly string[], text: string): string | undefined {
  const wanted = squash(text);
  if (!wanted) return undefined;
  return brands.find((b) => squash(b) === wanted);
}

/** What a search named, when it was a category or a brand rather than words to look for. */
export type NamedSearch = { kind: 'category'; id: string; name: string } | { kind: 'brand'; name: string };

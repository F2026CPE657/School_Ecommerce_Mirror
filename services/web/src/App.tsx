import { useEffect, useMemo, useRef, useState } from 'react';

import { loadCategoryTree } from './api.ts';
import { ProductDialog } from './ProductDialog.tsx';
import { ProductImage } from './ProductImage.tsx';
import { SearchBox } from './SearchBox.tsx';
import type { SearchBoxControl } from './SearchBox.tsx';

export { PLACEHOLDER_IMAGE } from './ProductImage.tsx';
import type {
  CategoryNode,
  GetProduct,
  ListCategories,
  PaginatedProducts,
  ProductSummary,
  SearchProducts,
} from './api.ts';
import { ActiveFilters, activeFilterCount, FilterPanel, matchBrand, matchCategory, SortSelect } from './Filters.tsx';
import type { FilterState, NamedSearch } from './Filters.tsx';

/** Products per page to start with. */
export const PAGE_SIZE = 12;
/** The "per page" choices (the service allows up to 100). */
export const PAGE_SIZES = [12, 24, 48] as const;

/** What the product cards need from the cart (Storefront builds it from useCart). */
export interface ShopCart {
  /** What's in the cart, by product id: the cart line's id and its quantity. */
  lines: ReadonlyMap<string, { itemId: string; quantity: number }>;
  /** Each resolves once the cart has changed, or rejects with a message to show. */
  add: (product: ProductSummary) => Promise<unknown>;
  setQuantity: (itemId: string, quantity: number) => Promise<unknown>;
  remove: (itemId: string) => Promise<unknown>;
}

type Results =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'done'; data: PaginatedProducts };

/** How many products are scanned for the brand list (PCAT-EXT-01's largest page). */
const BRAND_SCAN_SIZE = 100;

/**
 * The product search page (FR-2.1: search and browse without signing in).
 * Opens on the whole catalog; a search or a filter change replaces it and
 * goes back to page 1. Sort order is always offered (FR-2.10); the filters --
 * category (with its subcategories), price range, brand (FR-2.3, FR-2.4) --
 * appear once the customer has searched, or any time with the Filters button.
 *
 * A search for a category's name ("cheese", "dairy", "fruit") shows that
 * category, subcategories included, and a search for a brand's name
 * ("oatly", "city bakery") shows that brand's products, rather than products
 * whose name or description contains the words: the service matches neither
 * category nor brand names, so "cheese" would otherwise miss Fresh
 * Mozzarella. A link offers the plain text search instead.
 */
export function App({
  search,
  categories: listCategories,
  details,
  cart,
  searchBox,
}: {
  search: SearchProducts;
  /** The category list (PCAT-EXT-03). Without it, there's no category filter. */
  categories?: ListCategories;
  /** A product's details (PCAT-EXT-02). Without it, cards don't open. */
  details?: GetProduct;
  /** The cart. Without it, the cards have no cart buttons. */
  cart?: ShopCart;
  /**
   * A search box elsewhere (the navigation bar). Without it, the page shows
   * its own at the top.
   */
  searchBox?: SearchBoxControl;
}) {
  const [ownInput, setOwnInput] = useState('');
  const input = searchBox ? searchBox.value : ownInput;
  const setInput = searchBox ? searchBox.onChange : setOwnInput;
  /** What the customer last searched for, as typed (trimmed). */
  const [term, setTerm] = useState('');
  /** The text sent to the service: the term, or empty when it named a category or brand. */
  const [query, setQuery] = useState('');
  /** The category or brand the term named, if it did. */
  const [named, setNamed] = useState<NamedSearch>();
  const [filters, setFilters] = useState<FilterState>({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZE);
  /** The top of the results, scrolled to when the page changes. */
  const resultsTop = useRef<HTMLElement>(null);
  const [results, setResults] = useState<Results>({ status: 'loading' });
  const [tree, setTree] = useState<CategoryNode[]>();
  const [brands, setBrands] = useState<string[]>([]);
  // Whether the category and brand lists have loaded (or failed to), so a
  // search can tell category and brand names apart from other words.
  const [categoriesSettled, setCategoriesSettled] = useState(!listCategories);
  const [brandsSettled, setBrandsSettled] = useState(false);
  /** The product whose details are open, if any. */
  const [opened, setOpened] = useState<ProductSummary>();
  /**
   * Whether the filter panel shows: 'auto' shows it while there's a search,
   * 'open' / 'closed' are the customer's choice with the Filters button.
   */
  const [panel, setPanel] = useState<'auto' | 'open' | 'closed'>('auto');

  useEffect(() => {
    // Ignore a response that arrives after a newer search has started.
    let current = true;
    setResults({ status: 'loading' });
    search({ query: query || undefined, ...filters, page, pageSize }).then(
      (data) => current && setResults({ status: 'done', data }),
      (err: unknown) =>
        current && setResults({ status: 'error', message: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      current = false;
    };
  }, [search, query, filters, page, pageSize]);

  function goToPage(n: number) {
    setPage(n);
    // Start reading the new page from the top (jsdom has no scrollIntoView).
    resultsTop.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }

  function changePageSize(size: number) {
    setPageSize(size);
    setPage(1);
  }

  // The category tree, once. If it can't be loaded the page works without it.
  useEffect(() => {
    if (!listCategories) return;
    let current = true;
    loadCategoryTree(listCategories)
      .then(
        (t) => current && setTree(t),
        () => undefined,
      )
      .finally(() => current && setCategoriesSettled(true));
    return () => {
      current = false;
    };
  }, [listCategories]);

  // The brand list. The API has no brands endpoint, so they're collected from
  // one page of the whole catalog (up to 100 products, plenty for the sample
  // catalog). A larger catalog would need a brands endpoint.
  useEffect(() => {
    let current = true;
    search({ page: 1, pageSize: BRAND_SCAN_SIZE })
      .then(
        (data) =>
          current && setBrands([...new Set(data.items.map((p) => p.brand))].sort((a, b) => a.localeCompare(b))),
        () => undefined,
      )
      .finally(() => current && setBrandsSettled(true));
    return () => {
      current = false;
    };
  }, [search]);

  const categoryNames = useMemo(() => {
    const names = new Map<string, string>();
    const walk = (nodes: CategoryNode[]) => nodes.forEach((n) => (names.set(n.id, n.name), walk(n.children)));
    walk(tree ?? []);
    return names;
  }, [tree]);

  // The category or brand the search named, while it's still the one shown
  // (the customer hasn't picked another).
  const showingNamed =
    named?.kind === 'category'
      ? filters.category === named.id
        ? named
        : undefined
      : named?.kind === 'brand' && filters.brand?.toLowerCase() === named.name.toLowerCase()
        ? named
        : undefined;

  /** `filters` without the field a named search set. */
  function withoutNamed(f: FilterState): FilterState {
    if (showingNamed?.kind === 'category') return { ...f, category: undefined };
    if (showingNamed?.kind === 'brand') return { ...f, brand: undefined };
    return f;
  }

  /** Back to browsing everything: the filters go away, the sort order stays. */
  function clearSearch() {
    setTerm('');
    setQuery('');
    setNamed(undefined);
    setFilters({ sort: withoutRelevance(filters.sort) });
    setPage(1);
  }

  /**
   * Typing in the box. Emptying it (the box's × or deleting the text) clears
   * the search at once, without pressing Search.
   */
  function onInput(value: string) {
    setInput(value);
    if (!value.trim() && term) clearSearch();
  }

  // The same for a search box elsewhere, which reports only its text.
  useEffect(() => {
    if (searchBox && !searchBox.value.trim() && term) clearSearch();
    // Only a change of the box's text matters here.
  }, [searchBox?.value]);

  // A search submitted from a search box elsewhere (seq 0: none yet). Each
  // submit is applied once, after the category and brand lists have loaded:
  // a search from another page arrives as this page opens, before they have.
  const submittedSeq = searchBox?.submitted.seq ?? 0;
  const [appliedSeq, setAppliedSeq] = useState(0);
  const listsReady = categoriesSettled && brandsSettled;
  useEffect(() => {
    if (!searchBox || submittedSeq <= appliedSeq || !listsReady) return;
    setAppliedSeq(submittedSeq);
    applySearch(searchBox.submitted.text);
  }, [submittedSeq, appliedSeq, listsReady]);

  function applySearch(text: string) {
    const next = text.trim();
    if (!next) {
      clearSearch();
      return;
    }
    setTerm(next);
    setPage(1);
    // A new search shows the filters again, even if they were closed.
    if (panel === 'closed') setPanel('auto');

    // A category or brand set by an earlier named search doesn't carry over.
    const kept = withoutNamed(filters);
    const category = matchCategory(tree, next);
    const brand = category ? undefined : matchBrand(brands, next);
    if (category) {
      setNamed({ kind: 'category', id: category.id, name: category.name });
      setQuery('');
      setFilters({ ...kept, category: category.id, sort: withoutRelevance(kept.sort) });
    } else if (brand) {
      setNamed({ kind: 'brand', name: brand });
      setQuery('');
      setFilters({ ...kept, brand, sort: withoutRelevance(kept.sort) });
    } else {
      setNamed(undefined);
      setQuery(next);
      setFilters(kept);
    }
  }

  /** "Search for 'dairy' in product names instead". */
  function searchTextInstead() {
    setQuery(term);
    setNamed(undefined);
    setFilters(withoutNamed(filters));
    setPage(1);
  }

  function changeFilters(next: FilterState) {
    // Removing the category or brand a search named ("All categories", "All
    // brands", or its chip's ×) means the term is wanted as text after all.
    const removed =
      (showingNamed?.kind === 'category' && !next.category) || (showingNamed?.kind === 'brand' && !next.brand);
    if (removed) {
      setQuery(term);
      setNamed(undefined);
    }
    setFilters(next);
    setPage(1);
  }

  /**
   * Back to every product: clears every filter, the sort order, and the
   * search. The filter panel stays open, ready for new filters.
   */
  function resetFilters() {
    setInput('');
    setTerm('');
    setQuery('');
    setNamed(undefined);
    setFilters({});
    setPage(1);
    setPanel('open');
  }

  const filterCount = activeFilterCount(filters);
  const showFilters = panel === 'open' || (panel === 'auto' && Boolean(term));
  // Anything for Reset to clear: a filter, a sort order, or a search.
  const canReset = filterCount > 0 || Boolean(filters.sort) || Boolean(term);
  // Filters beyond what the search named, for the result count's wording.
  const extraFilters = filterCount - (showingNamed ? 1 : 0);
  // "in Dairy" / "from Oatly", for the result count.
  const scope = showingNamed && (showingNamed.kind === 'category' ? `in ${showingNamed.name}` : `from ${showingNamed.name}`);

  return (
    <div className="page">
      {opened && details && (
        <ProductDialog
          product={opened}
          details={details}
          cartControl={
            cart ? (inStock: boolean) => <CartControl product={opened} inStock={inStock} cart={cart} /> : undefined
          }
          onClose={() => setOpened(undefined)}
        />
      )}
      {searchBox ? (
        // The search box is in the navigation bar: a slim welcome on the
        // opening page, and just the (hidden) page heading after a search.
        term ? (
          <h1 className="visually-hidden">Search results</h1>
        ) : (
          <header className="hero">
            <div className="hero-text">
              <h1>Fresh groceries, delivered to your door</h1>
              <p>Fruit, vegetables, dairy and bakery favourites, picked fresh every day.</p>
            </div>
          </header>
        )
      ) : (
        <header className={term ? 'hero compact' : 'hero'}>
          <div className="hero-text">
            <h1>{term ? 'Find your groceries' : 'Fresh groceries, delivered to your door'}</h1>
            {!term && <p>Fruit, vegetables, dairy and bakery favourites, picked fresh every day.</p>}
          </div>
          <SearchBox value={input} onChange={onInput} onSubmit={() => applySearch(input)} />
        </header>
      )}

      <div className={showFilters ? 'shop-layout' : 'shop-layout no-filters'}>
        {showFilters && (
          <aside id="filter-panel" className="filter-sidebar" aria-label="Filters">
            <FilterPanel
              filters={filters}
              onChange={changeFilters}
              categories={tree}
              brands={brands}
              onReset={resetFilters}
              canReset={canReset}
            />
          </aside>
        )}

        <main ref={resultsTop}>
          <div className="results-bar">
            <Summary
              results={results}
              query={query}
              scope={scope}
              filtered={extraFilters > 0}
            />
            <div className="results-tools">
              <button
                type="button"
                className="secondary filters-button"
                aria-expanded={showFilters}
                aria-controls="filter-panel"
                onClick={() => setPanel(showFilters ? 'closed' : 'open')}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M4 6h16M7 12h10M10 18h4" />
                </svg>
                {showFilters ? 'Hide filters' : 'Filters'}
                {filterCount > 0 && <span className="badge">{filterCount}</span>}
              </button>
              <SortSelect
                sort={filters.sort}
                hasQuery={Boolean(query)}
                onChange={(sort) => changeFilters({ ...filters, sort })}
              />
            </div>
          </div>
          {showingNamed && (
            <p className="search-note">
              {showingNamed.kind === 'category'
                ? `Showing the ${showingNamed.name} category.`
                : `Showing products from ${showingNamed.name}.`}{' '}
              <button type="button" className="link" onClick={searchTextInstead}>
                Search for “{term}” in product names instead
              </button>
            </p>
          )}
          <ActiveFilters
            filters={filters}
            categoryName={(id) => categoryNames.get(id)}
            onChange={changeFilters}
            onReset={resetFilters}
            canReset={canReset}
          />
          {results.status === 'loading' && <SkeletonGrid />}
          {results.status === 'done' && (
            <>
              <ul className="grid">
                {results.data.items.map((product) => (
                  <ProductCard
                    key={product.id}
                    product={product}
                    cart={cart}
                    onOpen={details ? () => setOpened(product) : undefined}
                  />
                ))}
              </ul>
              <Pager data={results.data} onPage={goToPage} onPageSize={changePageSize} />
            </>
          )}
        </main>
      </div>
    </div>
  );
}

function Summary({
  results,
  query,
  scope,
  filtered,
}: {
  results: Results;
  query: string;
  /** "in Dairy" / "from Oatly", when the search named a category or brand. */
  scope?: string;
  filtered: boolean;
}) {
  if (results.status === 'loading') return <p className="status">Loading…</p>;
  if (results.status === 'error') {
    return (
      <p className="status error" role="alert">
        Couldn't load products: {results.message}
      </p>
    );
  }
  const { totalItems } = results.data;
  if (totalItems === 0) {
    if (scope) {
      return (
        <p className="status">{filtered ? `No products ${scope} match these filters.` : `No products ${scope} yet.`}</p>
      );
    }
    if (filtered) {
      return (
        <p className="status">
          {query ? `No products match “${query}” with these filters.` : 'No products match these filters.'}
        </p>
      );
    }
    return <p className="status">{query ? `No products match “${query}”.` : 'No products yet.'}</p>;
  }
  const noun = totalItems === 1 ? 'product' : 'products';
  if (scope) return <p className="status">{`${totalItems} ${noun} ${scope}`}</p>;
  if (query) return <p className="status">{`${totalItems} ${noun} for “${query}”`}</p>;
  return <p className="status">{filtered ? `${totalItems} ${noun}` : `All ${totalItems} ${noun}`}</p>;
}

function ProductCard({
  product,
  cart,
  onOpen,
}: {
  product: ProductSummary;
  cart?: ShopCart;
  /** Opens the product's details; its picture and name are the way in. */
  onOpen?: () => void;
}) {
  const inStock = product.availability === 'IN_STOCK';
  const media = (
    <>
      <ProductImage url={product.primaryImageUrl} name={product.name} />
      {!inStock && <span className="media-badge">Sold out</span>}
    </>
  );
  return (
    <li className={inStock ? 'card' : 'card sold-out'}>
      {onOpen ? (
        // The picture repeats the name's link for the mouse; keyboard and
        // screen-reader users get the one on the name.
        <button type="button" className="card-media card-open" tabIndex={-1} aria-hidden="true" onClick={onOpen}>
          {media}
        </button>
      ) : (
        <div className="card-media">{media}</div>
      )}
      <div className="card-body">
        <p className="card-brand">{product.brand}</p>
        <h2 className="card-name">
          {onOpen ? (
            <button type="button" className="card-title" aria-haspopup="dialog" onClick={onOpen}>
              {product.name}
            </button>
          ) : (
            product.name
          )}
        </h2>
        <div className="card-foot">
          <span className="price">${product.price}</span>
          <span className={inStock ? 'stock' : 'stock out'}>{inStock ? 'In stock' : 'Out of stock'}</span>
        </div>
        {cart && <CartControl product={product} inStock={inStock} cart={cart} />}
      </div>
    </li>
  );
}

/**
 * The page numbers to show: always the first and last, the current one and
 * its neighbours, with 'gap' where numbers are left out. 1 … 4 5 6 … 10.
 */
export function pageNumbers(current: number, total: number): (number | 'gap')[] {
  const shown = new Set([1, total, current - 1, current, current + 1]);
  // Don't hide a single number behind a gap: 1 2 3 4 5 rather than 1 … 3 4 5.
  if (current - 1 === 3) shown.add(2);
  if (current + 1 === total - 2) shown.add(total - 1);
  const pages = [...shown].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const out: (number | 'gap')[] = [];
  pages.forEach((n, i) => {
    if (i > 0 && n - pages[i - 1]! > 1) out.push('gap');
    out.push(n);
  });
  return out;
}

/**
 * Below the results: which products these are ("Showing 13–24 of 30"), the
 * page buttons, and how many to show per page. Hidden while everything fits
 * on one page of the smallest size.
 */
function Pager({
  data,
  onPage,
  onPageSize,
}: {
  data: PaginatedProducts;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}) {
  const { page, pageSize, totalItems, totalPages } = data;
  if (totalItems <= PAGE_SIZES[0] && totalPages <= 1) return null;
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, totalItems);
  return (
    <div className="pager-bar">
      <p className="pager-range">
        Showing {first}–{last} of {totalItems}
      </p>
      {totalPages > 1 && (
        <nav className="pager" aria-label="Pages">
          <button type="button" className="pager-step" disabled={page <= 1} onClick={() => onPage(page - 1)}>
            <span aria-hidden="true">‹ </span>Previous
          </button>
          <ol className="pager-numbers">
            {pageNumbers(page, totalPages).map((n, i) =>
              n === 'gap' ? (
                <li key={`gap${i}`} className="pager-gap" aria-hidden="true">
                  …
                </li>
              ) : (
                <li key={n}>
                  <button
                    type="button"
                    aria-label={`Page ${n}`}
                    aria-current={n === page ? 'page' : undefined}
                    onClick={() => n !== page && onPage(n)}
                  >
                    {n}
                  </button>
                </li>
              ),
            )}
          </ol>
          <span className="pager-status">
            Page {page} of {totalPages}
          </span>
          <button type="button" className="pager-step" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>
            Next<span aria-hidden="true"> ›</span>
          </button>
        </nav>
      )}
      <label className="pager-size">
        Show
        <select value={pageSize} onChange={(e) => onPageSize(Number(e.target.value))}>
          {PAGE_SIZES.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        per page
      </label>
    </div>
  );
}

/** The card's add button: "Adding…", then "Added ✓" for a moment, or the error. */
/**
 * The card's cart control. Not in the cart: "Add to cart". In the cart: a
 * stepper showing how many, where + adds one, − takes one away, and − at 1
 * removes it. The quantity comes from the cart itself, so it matches the
 * cart page and the cart count in the navigation bar.
 */
function CartControl({ product, inStock, cart }: { product: ProductSummary; inStock: boolean; cart: ShopCart }) {
  const line = cart.lines.get(product.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function run(change: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await change();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {line ? (
        <div className="card-stepper" role="group" aria-label={`${product.name} in cart`} aria-busy={busy}>
          <button
            type="button"
            aria-label={line.quantity === 1 ? `Remove ${product.name} from cart` : `Remove one ${product.name}`}
            disabled={busy}
            onClick={() =>
              run(() => (line.quantity === 1 ? cart.remove(line.itemId) : cart.setQuantity(line.itemId, line.quantity - 1)))
            }
          >
            −
          </button>
          <span className="card-stepper-count" aria-live="polite">
            <strong>{line.quantity}</strong>
          </span>
          <button
            type="button"
            aria-label={`Add one more ${product.name}`}
            disabled={busy || !inStock}
            onClick={() => run(() => cart.setQuantity(line.itemId, line.quantity + 1))}
          >
            +
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="add-to-cart"
          aria-label={`Add ${product.name} to cart`}
          disabled={!inStock || busy}
          onClick={() => run(() => cart.add(product))}
        >
          {busy ? 'Adding…' : 'Add to cart'}
        </button>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** "Best match" needs a query, so it can't stay on without one. */
function withoutRelevance(sort: FilterState['sort']): FilterState['sort'] {
  return sort === 'relevance' ? undefined : sort;
}

/** Grey placeholder cards while results load. */
function SkeletonGrid() {
  return (
    <ul className="grid" aria-hidden="true">
      {Array.from({ length: 8 }, (_, i) => (
        <li key={i} className="card skeleton">
          <div className="card-image" />
          <div className="card-body">
            <span className="bar short" />
            <span className="bar" />
            <span className="bar price" />
          </div>
        </li>
      ))}
    </ul>
  );
}

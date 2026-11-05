import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';

import type { PaginatedProducts, ProductSummary, SearchProducts } from './api.ts';

export const PAGE_SIZE = 12;

type Results =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'done'; data: PaginatedProducts };

/**
 * The product search page (FR-2.1: search and browse without signing in).
 * Opens on the whole catalog; a search replaces it and goes back to page 1.
 */
export function App({
  search,
  onAddToCart,
}: {
  search: SearchProducts;
  /** Adds one of the product to the cart; rejects with a message to show. Without it, cards have no button. */
  onAddToCart?: (product: ProductSummary) => Promise<unknown>;
}) {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [results, setResults] = useState<Results>({ status: 'loading' });

  useEffect(() => {
    // Ignore a response that arrives after a newer search has started.
    let current = true;
    setResults({ status: 'loading' });
    search({ query: query || undefined, page, pageSize: PAGE_SIZE }).then(
      (data) => current && setResults({ status: 'done', data }),
      (err: unknown) =>
        current && setResults({ status: 'error', message: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      current = false;
    };
  }, [search, query, page]);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setQuery(input.trim());
    setPage(1);
  }

  return (
    <div className="page">
      <header className="masthead">
        <h1 className="brand">FreshCart</h1>
        <form className="search" role="search" onSubmit={onSubmit}>
          <input
            type="search"
            aria-label="Search products"
            placeholder="Search groceries…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <button type="submit">Search</button>
        </form>
      </header>

      <main>
        <Summary results={results} query={query} />
        {results.status === 'done' && (
          <>
            <ul className="grid">
              {results.data.items.map((product) => (
                <ProductCard key={product.id} product={product} onAddToCart={onAddToCart} />
              ))}
            </ul>
            <Pager data={results.data} onPage={setPage} />
          </>
        )}
      </main>
    </div>
  );
}

function Summary({ results, query }: { results: Results; query: string }) {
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
    return <p className="status">{query ? `No products match “${query}”.` : 'No products yet.'}</p>;
  }
  const noun = totalItems === 1 ? 'product' : 'products';
  return <p className="status">{query ? `${totalItems} ${noun} for “${query}”` : `All ${totalItems} ${noun}`}</p>;
}

function ProductCard({
  product,
  onAddToCart,
}: {
  product: ProductSummary;
  onAddToCart?: (product: ProductSummary) => Promise<unknown>;
}) {
  const inStock = product.availability === 'IN_STOCK';
  return (
    <li className="card">
      <ProductImage url={product.primaryImageUrl} name={product.name} />
      <div className="card-body">
        <p className="card-brand">{product.brand}</p>
        <h2 className="card-name">{product.name}</h2>
        <div className="card-foot">
          <span className="price">${product.price}</span>
          <span className={inStock ? 'stock' : 'stock out'}>{inStock ? 'In stock' : 'Out of stock'}</span>
        </div>
        {onAddToCart && <AddToCart product={product} inStock={inStock} onAdd={onAddToCart} />}
      </div>
    </li>
  );
}

/** The product's image, or its initial when it has none or the image won't load. */
function ProductImage({ url, name }: { url: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  if (!url || failed) {
    return (
      <div className="card-image placeholder" aria-hidden="true">
        {name.charAt(0)}
      </div>
    );
  }
  return <img className="card-image" src={url} alt={name} onError={() => setFailed(true)} />;
}

function Pager({ data, onPage }: { data: PaginatedProducts; onPage: (page: number) => void }) {
  if (data.totalPages <= 1) return null;
  return (
    <nav className="pager" aria-label="Pages">
      <button type="button" disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>
        Previous
      </button>
      <span>
        Page {data.page} of {data.totalPages}
      </span>
      <button type="button" disabled={data.page >= data.totalPages} onClick={() => onPage(data.page + 1)}>
        Next
      </button>
    </nav>
  );
}

/** The card's add button: "Adding…", then "Added ✓" for a moment, or the error. */
function AddToCart({
  product,
  inStock,
  onAdd,
}: {
  product: ProductSummary;
  inStock: boolean;
  onAdd: (product: ProductSummary) => Promise<unknown>;
}) {
  const [state, setState] = useState<{ status: 'idle' | 'busy' | 'added' } | { status: 'error'; message: string }>({
    status: 'idle',
  });

  useEffect(() => {
    if (state.status !== 'added') return;
    const timer = setTimeout(() => setState({ status: 'idle' }), 1500);
    return () => clearTimeout(timer);
  }, [state]);

  async function add() {
    setState({ status: 'busy' });
    try {
      await onAdd(product);
      setState({ status: 'added' });
    } catch (err) {
      setState({ status: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }

  return (
    <>
      <button
        type="button"
        className="add-to-cart"
        aria-label={`Add ${product.name} to cart`}
        disabled={!inStock || state.status === 'busy'}
        onClick={add}
      >
        {state.status === 'busy' ? 'Adding…' : state.status === 'added' ? 'Added ✓' : 'Add to cart'}
      </button>
      {state.status === 'error' && (
        <p className="field-error" role="alert">
          {state.message}
        </p>
      )}
    </>
  );
}

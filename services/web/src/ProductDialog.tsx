import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import type { GetProduct, ProductDetail, ProductSummary } from './api.ts';
import { ProductImage } from './ProductImage.tsx';

// A product's details, in a window over the shop page (FR-2.5, ICD
// PCAT-EXT-02): images, brand, name, price, stock, category, and the
// description. Opened from a product card; closes with its × button, the
// Escape key, or a click outside it.

/** Few enough left to say how many. */
const LOW_STOCK = 10;

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'done'; data: ProductDetail };

export function ProductDialog({
  product,
  details,
  cartControl,
  onClose,
}: {
  /** The card's summary: shown at once, while the details load. */
  product: ProductSummary;
  details: GetProduct;
  /** The card's cart control, for the current stock; omitted without a cart. */
  cartControl?: (inStock: boolean) => ReactNode;
  onClose: () => void;
}) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [reloads, setReloads] = useState(0);
  const [shown, setShown] = useState(0);
  const closeButton = useRef<HTMLButtonElement>(null);
  // The latest onClose, so a parent re-render (e.g. a cart change) doesn't
  // re-run the open/close effect below and move focus.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    let current = true;
    setLoad({ status: 'loading' });
    details(product.id).then(
      (data) => current && setLoad({ status: 'done', data }),
      (err: unknown) =>
        current && setLoad({ status: 'error', message: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      current = false;
    };
  }, [details, product.id, reloads]);

  // While open: focus starts on the close button, Escape closes, the page
  // behind doesn't scroll, and focus goes back where it was afterwards.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      before?.focus();
    };
  }, []);

  const detail = load.status === 'done' ? load.data : undefined;
  const images = detail?.images ?? [];
  const inStock = (detail?.availability ?? product.availability) === 'IN_STOCK';
  const imageUrl = detail ? (images[shown]?.url ?? null) : product.primaryImageUrl;

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div
        className="product-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="product-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <button ref={closeButton} type="button" className="dialog-close" aria-label="Close" onClick={onClose}>
          ×
        </button>

        <div className="dialog-media">
          <ProductImage key={imageUrl ?? 'none'} url={imageUrl} name={product.name} className="dialog-image" />
          {images.length > 1 && (
            <div className="dialog-thumbs" role="group" aria-label="Images">
              {images.map((img, i) => (
                <button
                  key={img.id}
                  type="button"
                  className={i === shown ? 'thumb on' : 'thumb'}
                  aria-label={`Image ${i + 1} of ${images.length}`}
                  aria-pressed={i === shown}
                  onClick={() => setShown(i)}
                >
                  <img src={img.url} alt="" />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="dialog-info">
          <p className="card-brand">{product.brand}</p>
          <h2 id="product-dialog-title" className="dialog-title">
            {product.name}
          </h2>
          <div className="dialog-price-row">
            <span className="price">${detail?.price ?? product.price}</span>
            <Stock inStock={inStock} count={detail?.inventoryCount} />
          </div>

          {cartControl?.(inStock)}

          {load.status === 'loading' && <p className="status">Loading details…</p>}
          {load.status === 'error' && (
            <p className="status error" role="alert">
              {load.message}{' '}
              <button type="button" className="link" onClick={() => setReloads((n) => n + 1)}>
                Try again
              </button>
            </p>
          )}
          {detail && (
            <>
              <h3 className="dialog-heading">Description</h3>
              <p className="dialog-description">{detail.description || 'No description yet.'}</p>
              <dl className="dialog-facts">
                <div>
                  <dt>Category</dt>
                  <dd>{detail.category.name}</dd>
                </div>
                <div>
                  <dt>Brand</dt>
                  <dd>{detail.brand}</dd>
                </div>
                <div>
                  <dt>Product code</dt>
                  <dd>{detail.sku}</dd>
                </div>
              </dl>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** "In stock", "Only 5 left", or "Out of stock". */
function Stock({ inStock, count }: { inStock: boolean; count: number | undefined }) {
  if (!inStock) return <span className="stock out">Out of stock</span>;
  if (count !== undefined && count <= LOW_STOCK) return <span className="stock low">Only {count} left</span>;
  return <span className="stock">In stock</span>;
}

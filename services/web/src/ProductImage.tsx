import { useState } from 'react';
import type { CSSProperties } from 'react';

/** The shared image for products without one (public/images/products/placeholder.svg). */
export const PLACEHOLDER_IMAGE = `${import.meta.env.BASE_URL}images/products/placeholder.svg`;

/**
 * The product's image. A product with none, or whose image won't load, gets
 * the shared placeholder image; if even that won't load, a tile with the
 * product's initial.
 */
export function ProductImage({
  url,
  name,
  className = 'card-image',
}: {
  url: string | null;
  name: string;
  /** 'card-image' on a card; the details window uses its own. */
  className?: string;
}) {
  // 0: the product's own image, 1: the placeholder, 2: the initial.
  const [fallback, setFallback] = useState(url ? 0 : 1);
  if (fallback === 2) {
    return (
      // A soft colour per product, so these tiles don't all look alike.
      <div
        className={`${className} initial`}
        aria-hidden="true"
        style={{ '--hue': (name.charCodeAt(0) * 47 + name.length * 13) % 360 } as CSSProperties}
      >
        {name.charAt(0)}
      </div>
    );
  }
  if (fallback === 1) {
    // Decorative: the product's name is right below it.
    return <img className={`${className} placeholder`} src={PLACEHOLDER_IMAGE} alt="" onError={() => setFallback(2)} />;
  }
  return <img className={className} src={url!} alt={name} onError={() => setFallback(1)} />;
}

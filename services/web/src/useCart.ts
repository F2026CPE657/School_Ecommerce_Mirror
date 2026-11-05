import { useCallback, useEffect, useRef, useState } from 'react';

import type { Cart, CartApi } from './cart-api.ts';

export interface CartState {
  /** Undefined until the first load finishes. */
  cart: Cart | undefined;
  /** Why the last load failed, if it did. */
  loadError: string | undefined;
  /** Shown once after a guest cart was merged into the user's (FR-3.12). */
  mergeNotice: string | undefined;
  dismissMergeNotice: () => void;
  reload: () => void;
  /** Each action resolves with the updated cart, or rejects with a CartRequestError. */
  add: (productId: string, quantity?: number) => Promise<Cart>;
  setQuantity: (itemId: string, quantity: number) => Promise<Cart>;
  remove: (itemId: string) => Promise<Cart>;
}

/**
 * The cart, shared by the whole page. Loads it on start and again whenever
 * `identity` changes (sign in / sign out), which is also when the service
 * merges a guest cart into the user's.
 */
export function useCart(api: CartApi, identity: string): CartState {
  const [cart, setCart] = useState<Cart>();
  const [loadError, setLoadError] = useState<string>();
  const [mergeNotice, setMergeNotice] = useState<string>();
  const [reloads, setReloads] = useState(0);
  // Responses to an older identity's requests must not overwrite the cart.
  const generation = useRef(0);

  const receive = useCallback((next: Cart) => {
    setCart(next);
    setLoadError(undefined);
    if (next.merge?.merged) {
      setMergeNotice(
        next.merge.adjustedProductIds.length > 0
          ? "We've added the items from your guest cart. Some quantities were reduced to what's in stock."
          : "We've added the items from your guest cart.",
      );
    }
    return next;
  }, []);

  useEffect(() => {
    const mine = ++generation.current;
    api.get().then(
      (next) => mine === generation.current && receive(next),
      (err: unknown) => mine === generation.current && setLoadError(err instanceof Error ? err.message : String(err)),
    );
  }, [api, identity, reloads, receive]);

  const act = useCallback(
    async (request: () => Promise<Cart>) => {
      const mine = generation.current;
      const next = await request();
      if (mine === generation.current) receive(next);
      return next;
    },
    [receive],
  );

  return {
    cart,
    loadError,
    mergeNotice,
    dismissMergeNotice: useCallback(() => setMergeNotice(undefined), []),
    reload: useCallback(() => setReloads((n) => n + 1), []),
    add: useCallback((productId, quantity = 1) => act(() => api.add(productId, quantity)), [act, api]),
    setQuantity: useCallback((itemId, quantity) => act(() => api.setQuantity(itemId, quantity)), [act, api]),
    remove: useCallback((itemId) => act(() => api.remove(itemId)), [act, api]),
  };
}

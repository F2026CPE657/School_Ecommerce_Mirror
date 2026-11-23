import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { getProduct, listCategories, searchProducts } from './api.ts';
import { httpAuthApi } from './auth-api.ts';
import { Storefront } from './Storefront.tsx';
import './styles.css';

// Every call goes to the backend through the gateway under /api (see
// vite.config.ts): products and categories, accounts, cart, and checkout.
// Bound once here, so the page doesn't reload them on every render.
const search = (params: Parameters<typeof searchProducts>[0]) => searchProducts(params);
const categories = (parentId?: string) => listCategories(parentId);
const product = (productId: string) => getProduct(productId);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Storefront search={search} categories={categories} product={product} auth={httpAuthApi()} />
  </StrictMode>,
);

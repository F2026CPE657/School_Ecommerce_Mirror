import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { searchProducts } from './api.ts';
import { httpAuthApi } from './auth-api.ts';
import { Storefront } from './Storefront.tsx';
import './styles.css';

// Every call goes to the real services through the gateway under /api (see
// vite.config.ts in development): product search, sign in / create account,
// the cart, and checkout.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Storefront search={(search) => searchProducts(search)} auth={httpAuthApi()} />
  </StrictMode>,
);

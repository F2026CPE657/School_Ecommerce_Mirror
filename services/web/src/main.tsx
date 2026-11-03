import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { stubSearchProducts } from './api.ts';
import { httpAuthApi } from './auth-api.ts';
import { Storefront } from './Storefront.tsx';
import './styles.css';

// Product search is stubbed until the gateway serves the real catalog; then
// swap in `searchProducts` from ./api.ts. Sign in / create account are real:
// they call the Auth Service through the gateway (see vite.config.ts).
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Storefront search={stubSearchProducts} auth={httpAuthApi()} />
  </StrictMode>,
);

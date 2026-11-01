import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { stubSearchProducts } from './api.ts';
import { App } from './App.tsx';
import './styles.css';

// Stubbed until the gateway routes /api/products to the Product Search
// Service; then swap in `searchProducts` from ./api.ts.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App search={stubSearchProducts} />
  </StrictMode>,
);

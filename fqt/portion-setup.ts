import { afterAll } from 'vitest';

import { closeForwards } from './lib/kube.ts';

// Runs in every portion's worker. Each portion has its own port-forwards
// (lib/kube.ts serviceUrl); stop them when the portion ends, so none are left
// holding the driver's local ports (global-setup.ts runs in another process
// and can't reach them).
afterAll(() => {
  closeForwards();
});

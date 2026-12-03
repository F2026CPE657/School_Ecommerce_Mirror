// npm run fqt:order-status -- <order number> <STATUS>: acts as support staff
// (S-01 in the FQT plan) and moves one order to a new status through the
// Checkout service's internal route (CHK-INT-01), which the storefront has no
// screen for. The customer then sees the change on the order's page.
// STATUS is PROCESSING, SHIPPED, DELIVERED, or CANCELLED.

import { internal } from './lib/http.ts';
import { closeForwards } from './lib/kube.ts';

const [orderId, status] = process.argv.slice(2);
const STATUSES = ['PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'];

if (!orderId || !status || !STATUSES.includes(status.toUpperCase())) {
  console.error('usage: npm run fqt:order-status -- <order number> <PROCESSING|SHIPPED|DELIVERED|CANCELLED>');
  process.exit(2);
}

try {
  const res = await internal('checkout', 'POST', `/internal/orders/${encodeURIComponent(orderId)}/status`, {
    body: { newStatus: status.toUpperCase() },
  });
  if (res.status === 200) {
    console.log(`Order ${orderId} is now ${res.body.status ?? status.toUpperCase()}. Refresh the order's page in the store to see it.`);
  } else {
    const error = res.body?.error;
    console.error(`Not changed (${res.status} ${error?.code ?? ''}): ${error?.message ?? JSON.stringify(res.body)}`);
    process.exitCode = 1;
  }
} finally {
  closeForwards();
}

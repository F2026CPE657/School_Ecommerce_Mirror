import { useEffect, useState } from 'react';

import { formatAddress, formatPayment, ORDER_STATUS_LABELS } from './checkout-api.ts';
import type { CheckoutApi, OrderDetail, OrderList, OrderStatus } from './checkout-api.ts';
import { OrderLines, TotalsTable } from './CheckoutPage.tsx';
import { formatMoney } from './client.ts';

// A signed-in customer's order history (FR-1.20, CHK-EXT-06) and one order's
// details with its status history (CHK-EXT-07).

type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'done'; data: T };

function useLoad<T>(load: () => Promise<T>, deps: unknown[]): [Load<T>, () => void] {
  const [state, setState] = useState<Load<T>>({ status: 'loading' });
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    let current = true;
    setState({ status: 'loading' });
    load().then(
      (data) => current && setState({ status: 'done', data }),
      (err: unknown) =>
        current && setState({ status: 'error', message: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      current = false;
    };
    // `load` is a new function every render; `deps` say when to load again.
  }, [...deps, reloads]);
  return [state, () => setReloads((n) => n + 1)];
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function StatusBadge({ status }: { status: OrderStatus }) {
  return <span className={`order-status ${status.toLowerCase()}`}>{ORDER_STATUS_LABELS[status]}</span>;
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <p className="status error" role="alert">
      {message}{' '}
      <button type="button" className="link" onClick={onRetry}>
        Try again
      </button>
    </p>
  );
}

export function OrdersPage({ api, onShop }: { api: CheckoutApi; onShop: () => void }) {
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string>();
  const [list, reload] = useLoad<OrderList>(() => api.listOrders(page), [api, page]);

  if (openId) return <OrderDetailView api={api} orderId={openId} onBack={() => setOpenId(undefined)} />;

  return (
    <main className="orders-page">
      <h2>Your orders</h2>
      {list.status === 'loading' && <p className="status">Loading…</p>}
      {list.status === 'error' && <LoadError message={list.message} onRetry={reload} />}
      {list.status === 'done' && list.data.totalItems === 0 && (
        <div className="cart-empty">
          <p className="status">You haven't placed any orders yet.</p>
          <button type="button" onClick={onShop}>
            Start shopping
          </button>
        </div>
      )}
      {list.status === 'done' && list.data.orders.length > 0 && (
        <>
          <ul className="order-list">
            {list.data.orders.map((o) => (
              <li key={o.orderId}>
                <button
                  type="button"
                  className="order-row"
                  aria-label={`Order from ${formatDate(o.createdAt)}, ${formatMoney(o.total, o.currency)}, ${ORDER_STATUS_LABELS[o.status]}`}
                  onClick={() => setOpenId(o.orderId)}
                >
                  <span className="order-row-main">
                    <strong>{formatDate(o.createdAt)}</strong>
                    <span className="summary-note">
                      {o.itemCount} {o.itemCount === 1 ? 'item' : 'items'} · #{o.orderId.slice(0, 8)}
                    </span>
                  </span>
                  <StatusBadge status={o.status} />
                  <strong className="order-row-total">{formatMoney(o.total, o.currency)}</strong>
                </button>
              </li>
            ))}
          </ul>
          {list.data.totalPages > 1 && (
            <nav className="pager" aria-label="Order pages">
              <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Previous
              </button>
              <span>
                Page {list.data.page} of {list.data.totalPages}
              </span>
              <button type="button" disabled={page >= list.data.totalPages} onClick={() => setPage(page + 1)}>
                Next
              </button>
            </nav>
          )}
        </>
      )}
    </main>
  );
}

function OrderDetailView({ api, orderId, onBack }: { api: CheckoutApi; orderId: string; onBack: () => void }) {
  const [order, reload] = useLoad<OrderDetail>(() => api.getOrder(orderId), [api, orderId]);

  return (
    <main className="orders-page">
      <button type="button" className="link" onClick={onBack}>
        ← All orders
      </button>
      {order.status === 'loading' && <p className="status">Loading…</p>}
      {order.status === 'error' && <LoadError message={order.message} onRetry={reload} />}
      {order.status === 'done' && (
        <>
          <div className="order-head">
            <h2>Order from {formatDate(order.data.createdAt)}</h2>
            <StatusBadge status={order.data.status} />
          </div>
          <p className="order-number">
            Order number <code>{order.data.orderId}</code>
          </p>
          <OrderLines items={order.data.items} currency={order.data.currency} />
          <div className="review-details">
            <section className="review-section">
              <h4>Delivering to</h4>
              <p>{formatAddress(order.data.shippingAddress)}</p>
            </section>
            <section className="review-section">
              <h4>Paid with</h4>
              <p>
                {formatPayment(order.data.payment)}
                {order.data.payment.status === 'VOIDED' && ' (refunded)'}
              </p>
            </section>
          </div>
          <TotalsTable totals={order.data} />
          <h3>History</h3>
          <ol className="history">
            {order.data.statusHistory.map((h) => (
              <li key={`${h.status}-${h.changedAt}`}>
                <StatusBadge status={h.status} /> <time dateTime={h.changedAt}>{formatDateTime(h.changedAt)}</time>
              </li>
            ))}
          </ol>
        </>
      )}
    </main>
  );
}

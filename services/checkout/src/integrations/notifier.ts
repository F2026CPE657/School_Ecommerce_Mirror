// Order email notifications. Implements SRS v1.2 (docs/srs.md) FR-4.16
// (partial: order-confirmation email only; no status-change emails).

/** The ORDER_CONFIRMATION email's data (Checkout ICD v1.2 §5.8; FR-4.16). */
export interface OrderConfirmationMessage {
  to: string;
  orderId: string;
  total: string;
  currency: string;
  items: { name: string; quantity: number; lineTotal: string }[];
}

/**
 * The Notification Component (Checkout ICD v1.2 §5.8; SDD §4.5.4): a shared,
 * asynchronous dispatcher. Fire-and-forget with retry, always called after
 * the invoking transaction commits, so an email outage cannot block or fail
 * an order (TC-INT-004) and no email is sent for a rolled-back order
 * (TC-CHK-024). The
 * recipient is orders.contact_email.
 * ICD v1.2 gaps: v1.2's contract is Notification.send({ to, template:
 * "ORDER_CONFIRMATION" | "ORDER_STATUS_CHANGED", data: { orderId, status,
 * previousStatus, items, total, currency } }). Here there is a single
 * orderConfirmed() call carrying the same order data, and no status-change
 * emails, because CHK-INT-01 isn't implemented.
 */
export interface Notifier {
  orderConfirmed(message: OrderConfirmationMessage): void;
}

/**
 * Logs the email instead of sending it; the Email Delivery Service is a stub
 * in this release (Checkout ICD §2). Delivery happens after the current request, as a
 * real queue would.
 */
export const consoleNotifier: Notifier = {
  orderConfirmed(message) {
    setImmediate(() => {
      console.log(`[email] order confirmation for ${message.orderId} -> ${message.to} (${message.total} ${message.currency})`);
    });
  },
};

/** What the order-confirmation email says (FR-4.9). */
export interface OrderConfirmationMessage {
  to: string;
  orderId: string;
  total: string;
  currency: string;
  items: { name: string; quantity: number; lineTotal: string }[];
}

/**
 * The Notification Component (shared with the Auth Service). Fire-and-forget:
 * `orderConfirmed` only queues the message, and an email outage must never
 * fail or roll back an order (TC-INT-004).
 */
export interface Notifier {
  orderConfirmed(message: OrderConfirmationMessage): void;
}

/**
 * Logs the email instead of sending it, until the Email Delivery Service is
 * wired up. Delivery happens after the current request, as a real queue would.
 */
export const consoleNotifier: Notifier = {
  orderConfirmed(message) {
    setImmediate(() => {
      console.log(`[email] order confirmation for ${message.orderId} -> ${message.to} (${message.total} ${message.currency})`);
    });
  },
};

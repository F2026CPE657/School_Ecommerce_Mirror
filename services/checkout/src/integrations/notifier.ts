// Order email notifications. Implements SRS v1.2 (docs/srs.md) FR-4.16:
// ORDER_CONFIRMATION is sent by CHK-EXT-05, ORDER_STATUS_CHANGED by
// CHK-INT-01.
// "ICD" and bare § references here are to the Checkout/Order Service ICD
// v1.2 (docs/icd/checkout-order-service.md); TC numbers are STP v1.1.

/** §5.8 templates. */
export type NotificationTemplate = 'ORDER_CONFIRMATION' | 'ORDER_STATUS_CHANGED';

/** §5.8 Notification.send(payload). */
export interface NotificationMessage {
  /** orders.contact_email: the token's email claim or the guest's contact email. */
  to: string;
  template: NotificationTemplate;
  data: {
    orderId: string;
    status: string;
    previousStatus: string | null;
    items: { name: string; quantity: number; lineTotal: string }[];
    total: string;
    currency: string;
  };
}

/**
 * The Notification Component (§5.8; SDD §4.5.4): a shared, asynchronous
 * dispatcher. send() is fire-and-forget and returns no result; the component
 * retries delivery and logs failures, which never surface as a Checkout
 * error. It is always called after the invoking transaction commits, so an
 * email outage cannot block or fail an order (TC-INT-004) and no email is
 * sent for a rolled-back order (TC-CHK-024).
 */
export interface Notifier {
  send(message: NotificationMessage): void;
}

export interface StubNotifierOptions {
  /**
   * Delivers one message to the Email Delivery Service; throwing (or
   * rejecting) counts as a failed attempt. Default: log it.
   */
  deliver?: (message: NotificationMessage) => void | Promise<void>;
  /** Delivery attempts before giving up (default 3). */
  attempts?: number;
  /** Delay before each retry (default 1,000 ms). */
  retryDelayMs?: number;
}

/**
 * The release stub for the Notification Component: the Email Delivery
 * Service is a stub in this release (SRS §2.5). Every payload passed to
 * send() is recorded in `sent` (TC-INT-003) and then delivered after the
 * current request, as a real queue would, retrying a failed delivery up to
 * `attempts` times (TC-INT-004). The default delivery logs the recipient and
 * template.
 */
export function createStubNotifier(options: StubNotifierOptions = {}): Notifier & { sent: NotificationMessage[] } {
  const {
    deliver = (m: NotificationMessage) => {
      console.log(`[email] ${m.template} for order ${m.data.orderId} -> ${m.to} (${m.data.total} ${m.data.currency})`);
    },
    attempts = 3,
    retryDelayMs = 1_000,
  } = options;
  const sent: NotificationMessage[] = [];

  async function deliverWithRetry(message: NotificationMessage): Promise<void> {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        await deliver(message);
        return;
      } catch (err) {
        console.error(
          `[email] ${message.template} for order ${message.data.orderId}: attempt ${attempt} of ${attempts} failed:`,
          (err as Error).message,
        );
        if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }

  return {
    sent,
    send(message) {
      sent.push(message);
      setImmediate(() => void deliverWithRetry(message));
    },
  };
}

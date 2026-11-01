import { ApiError } from '@ecommerce/shared';

// No SRS functional requirement; structured error responses per SRS v1.2
// (docs/srs.md) §3.6.1.
// "ICD" and bare § and Table references here are to the Checkout/Order
// Service ICD v1.2 (docs/icd/checkout-order-service.md).
//
// Constructors for the Error Code Catalog (ICD v1.2 §7, Table 7-1), so routes
// read as `throw cartEmpty()`. The HTTP status comes from the shared
// ERROR_STATUS map, and the shared errorHandler (@ecommerce/shared) renders
// the envelope, including 503 SERVICE_UNAVAILABLE when the database is
// unreachable (§8.1, TC-INT-006). 404 ORDER_NOT_FOUND and 409
// INVALID_STATUS_TRANSITION belong to CHK-INT-01 (§5.9).

export function validationError(message: string, field?: string): ApiError {
  return new ApiError('VALIDATION_ERROR', message, field ? { field } : {});
}

export function unauthorized(message = 'Authentication required.'): ApiError {
  return new ApiError('UNAUTHORIZED', message);
}

export function forbidden(): ApiError {
  return new ApiError('FORBIDDEN', 'Access denied.');
}

export function cartEmpty(): ApiError {
  return new ApiError('CART_EMPTY', 'Your cart is empty.');
}

/** §4.2 Ordering: details.requiredStep names the step that must be completed first. */
export function stepOutOfOrder(requiredStep: 'ADDRESS' | 'PAYMENT' | 'REVIEW'): ApiError {
  const message = {
    ADDRESS: 'Complete the shipping address step first.',
    PAYMENT: 'Complete the payment step first.',
    REVIEW: 'Review your order before confirming.',
  }[requiredStep];
  return new ApiError('CHECKOUT_STEP_OUT_OF_ORDER', message, { requiredStep });
}

export function sessionExpired(): ApiError {
  return new ApiError('CHECKOUT_SESSION_EXPIRED', 'Your checkout session has expired.');
}

export function summaryStale(): ApiError {
  return new ApiError('SUMMARY_STALE', 'Your order changed since you reviewed it. Please review again.');
}

export function insufficientInventory(productIds: string[]): ApiError {
  return new ApiError('INSUFFICIENT_INVENTORY', 'Some items are no longer available in the requested quantity.', {
    productIds,
  });
}

export function cartAlreadyConverted(): ApiError {
  return new ApiError('CART_ALREADY_CONVERTED', 'This cart has already been ordered.');
}

/** §5.3, §5.4, §8.1: the Cart or Auth Service could not be reached or answered unexpectedly. */
export function dependencyUnavailable(): ApiError {
  return new ApiError('DEPENDENCY_UNAVAILABLE', 'A required service is temporarily unavailable.');
}

/** CHK-INT-01 (§5.9): no order with the given identifier exists. */
export function orderNotFound(): ApiError {
  return new ApiError('ORDER_NOT_FOUND', 'Order not found.');
}

/** CHK-INT-01 (§5.9, Table 6-6): the transition is not permitted. */
export function invalidStatusTransition(currentStatus: string, newStatus: string): ApiError {
  return new ApiError('INVALID_STATUS_TRANSITION', `Cannot transition from ${currentStatus} to ${newStatus}.`, {
    currentStatus,
    newStatus,
  });
}

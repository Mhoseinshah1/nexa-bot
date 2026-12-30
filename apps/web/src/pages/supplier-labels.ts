export const scenarioLabels = {
  SUCCESS: 'web.supplier_mock_ok',
  TIMEOUT: 'web.supplier_mock_timeout',
  DELAYED: 'web.supplier_mock_delayed',
  REJECTION: 'web.supplier_mock_rejected',
  THROTTLED: 'web.supplier_mock_throttled',
} as const;
export const resultLabels = {
  UNKNOWN: 'web.supplier_mock_unknown',
  DELIVERY_PENDING: 'web.supplier_mock_waiting',
  DELIVERED: 'web.supplier_mock_delivered',
  REJECTED: 'web.supplier_mock_rejected',
  MANUAL_REVIEW: 'web.supplier_mock_manual',
  REFUNDED: 'web.supplier_mock_refunded',
  CANCELLED: 'web.supplier_mock_cancelled',
  RATE_LIMITED: 'web.supplier_mock_throttled',
} as const;

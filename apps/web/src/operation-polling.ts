import type {
  fetchBulkOperation,
  fetchTenantRestores,
  fetchServiceOperations,
  fetchLegacyCompaction,
} from './api/client';
import { pollUnlessFinalWhile } from './polling';

export const BULK_LIVE_REFRESH_MS = 5_000;

export const pollBulk = pollUnlessFinalWhile<Awaited<ReturnType<typeof fetchBulkOperation>>>(
  BULK_LIVE_REFRESH_MS,
  (data) => data.operation.state === 'RUNNING',
);
export const pollService = pollUnlessFinalWhile<Awaited<ReturnType<typeof fetchServiceOperations>>>(
  5_000,
  (data) => data.operations.some((op) => op.state === 'PLANNED' || op.state === 'IN_FLIGHT'),
);
export const pollRestores = pollUnlessFinalWhile<Awaited<ReturnType<typeof fetchTenantRestores>>>(
  5_000,
  (data) =>
    data.restores.some(
      (row) =>
        row.state === 'VERIFYING' ||
        row.state === 'APPLYING' ||
        (row.state === 'VERIFIED' && row.confirmRequestedAt !== null),
    ),
);
export const pollCompaction = pollUnlessFinalWhile<
  Awaited<ReturnType<typeof fetchLegacyCompaction>>
>(5_000, (data) => {
  const state = data.run?.state;
  return state !== undefined && state !== 'COMPLETED' && state !== 'FAILED';
});

import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  supplierRehearsalCommandSchema,
  type CorrelationId,
  type TenantContext,
} from '@nexa/contracts';
import { SupplierRehearsalLoop } from '../../apps/api/src/modules/commerce/digital-fulfillment/application/supplier-rehearsal-loop';

describe('automatic rehearsal boundary', () => {
  it('refuses duplicate grants, unbounded prices, credentials and live destinations', () => {
    const offer = {
      mappingId: randomUUID(),
      supplierId: randomUUID(),
      variantId: randomUUID(),
      sku: 'S',
      unitMinor: '30',
    };
    const command = {
      action: 'ENABLE',
      expectedRevision: null,
      currency: 'USD',
      budgetMinor: '60',
      scenario: 'SUCCESS',
      manualFallback: false,
      offers: [offer],
      idempotencyKey: randomUUID(),
    };
    expect(supplierRehearsalCommandSchema.parse(command)).toEqual(command);
    for (const unsafe of [
      { offers: [offer, offer] },
      { offers: [] },
      { budgetMinor: '0' },
      { offers: [{ ...offer, unitMinor: '-1' }] },
      { budgetMinor: '9999999999999999999' },
      { token: 'secret' },
      { url: 'https://example.test' },
    ]) {
      expect(supplierRehearsalCommandSchema.safeParse({ ...command, ...unsafe }).success).toBe(
        false,
      );
    }
  });
  it('bounds each pass, drains on stop and never runs two local passes together', async () => {
    const scope = { tenantId: randomUUID() as TenantContext['tenantId'], botInstanceId: null };
    const correlation = randomUUID() as CorrelationId;
    let finish!: (ok: boolean) => void;
    const waiting = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const tick = vi.fn(async () => waiting);
    const loop = new SupplierRehearsalLoop(
      { tick },
      {
        scope: () => scope,
        correlationId: () => correlation,
        clock: { now: () => new Date() },
        logger: { error: vi.fn() },
      },
    );
    const first = loop.tick();
    await loop.tick();
    expect(tick).toHaveBeenCalledTimes(1);
    expect(tick).toHaveBeenCalledWith(scope, correlation);
    const stopped = loop.stop();
    finish(true);
    await Promise.all([first, stopped]);
    expect(tick).toHaveBeenCalledTimes(4);
  });
});

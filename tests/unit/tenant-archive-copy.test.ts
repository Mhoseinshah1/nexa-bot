import { describe, expect, it } from 'vitest';
import { PLATFORM_ERROR_CODES } from '@nexa/contracts';
import {
  bufferWithin,
  decodeCopyLine,
  encodeCopyLine,
  SELF_REFERENCE_BUFFER_LIMITS,
} from '../../apps/api/src/modules/platform/backup/infrastructure/tenant-archive-copy';
import { secretSlots } from '../../apps/api/src/modules/platform/backup/infrastructure/tenant-archive-secrets';

/** Phase 6B PR-1: the tenant archive's row format and its fixed buffering bound. */
describe('tenant archive rows', () => {
  it('round-trips every value COPY text escapes, and NULL', () => {
    const row = ['a\tb', 'line\nnext', 'back\\slash', null, '', 'ف\r\v\f\b'];
    const line = encodeCopyLine(row);
    expect(line.endsWith('\n')).toBe(true);
    expect(line.slice(0, -1).split('\t')).toHaveLength(row.length);
    expect(decodeCopyLine(line.slice(0, -1))).toEqual(row);
  });

  it('refuses an escape COPY never writes', () => {
    expect(() => decodeCopyLine('a\\qb')).toThrow();
  });

  it('bounds a self-referencing table by fixed limits, never the archive', () => {
    expect(SELF_REFERENCE_BUFFER_LIMITS.rows).toBeLessThanOrEqual(200_000);
    const buffer: (string | null)[][] = [];
    const state = { bytes: 0 };
    bufferWithin(buffer, [['x'], ['y']], state, 't', { rows: 2, bytes: 100 });
    expect(buffer).toHaveLength(2);
    expect(() => bufferWithin(buffer, [['z']], state, 't', { rows: 2, bytes: 100 })).toThrow(
      expect.objectContaining({ code: PLATFORM_ERROR_CODES.BACKUP_ARCHIVE_MALFORMED }),
    );
    expect(() =>
      bufferWithin([], [['a'.repeat(101)]], { bytes: 0 }, 't', { rows: 10, bytes: 100 }),
    ).toThrow();
  });
});

describe('tenant archive signing secret columns', () => {
  const previous = [
    'tonpays_v2_previous_webhook_secret_ciphertext',
    'tonpays_v2_previous_webhook_secret_key_id',
    'tonpays_v2_previous_webhook_secret_until',
  ];
  const legacy = [
    'id',
    'tenant_id',
    'api_key_ciphertext',
    'api_key_key_id',
    'webhook_secret_ciphertext',
    'webhook_secret_key_id',
    'verify_key_ciphertext',
    'verify_key_key_id',
  ];
  const historicalHead = {
    lastTag: '0431_digital_gateway_rollout',
    count: 432,
    lastWhen: 1,
    lastHash: 'a'.repeat(64),
  };
  const currentHead = { ...historicalHead, lastTag: '0432_tonpays_v2', count: 433 };
  const slots = (columns: string[], head?: typeof historicalHead) =>
    secretSlots('payment_gateway_credentials', columns, head);

  it('reads legacy stock without the digest table and binds new archived keys to their tenant', () => {
    const oldHead = { ...historicalHead, lastTag: '0479_digital_product_pricing', count: 480 };
    const legacyColumns = ['tenant_id', 'id', 'variant_id', 'code_ciphertext', 'code_key_id'];
    expect(secretSlots('dp_inventory_items', legacyColumns, oldHead)).toEqual([
      { purpose: 'digital_inventory.code', ciphertext: 3, keyId: 4, entityId: 1, tenantId: 0 },
    ]);
    expect(
      secretSlots('dp_inventory_digest_keys', ['tenant_id', 'digest_ciphertext', 'digest_key_id']),
    ).toEqual([
      {
        purpose: 'digital_inventory.digest_key',
        ciphertext: 1,
        keyId: 2,
        entityId: 0,
        tenantId: 0,
      },
    ]);
    expect(() => secretSlots('dp_inventory_digest_keys', ['tenant_id'])).toThrow('not readable');
  });

  it('only omits the entire previous TonPays V2 signing-key layout at a historical archive head', () => {
    expect(slots(legacy, historicalHead).map(({ purpose }) => purpose)).toEqual([
      'payment_gateway.api_key',
      'payment_gateway.webhook_secret',
      'payment_gateway.verify_key',
    ]);
    expect(() => slots(legacy)).toThrow('not readable');
    expect(() => slots(legacy, currentHead)).toThrow('not readable');
    expect(slots([...legacy, ...previous], currentHead)).toContainEqual({
      purpose: 'payment_gateway.tonpays_v2_previous_webhook_secret',
      ciphertext: legacy.length,
      keyId: legacy.length + 1,
      entityId: 0,
      tenantId: 1,
    });
  });

  it('rejects any incomplete previous secret layout and keeps legacy context and keys mandatory', () => {
    for (const column of previous) {
      expect(() => slots([...legacy, column], historicalHead)).toThrow('not readable');
      expect(() =>
        slots(
          [...legacy, ...previous].filter((candidate) => candidate !== column),
          currentHead,
        ),
      ).toThrow('not readable');
    }
    for (const column of [
      'tenant_id',
      'id',
      'webhook_secret_key_id',
      'webhook_secret_ciphertext',
    ]) {
      expect(() =>
        slots(
          legacy.filter((candidate) => candidate !== column),
          historicalHead,
        ),
      ).toThrow('not readable');
    }
  });
});

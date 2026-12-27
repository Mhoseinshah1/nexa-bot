import { describe, expect, it } from 'vitest';
import { timestampedSignatureOf } from '../../apps/api/src/modules/commerce/payments/infrastructure/timestamped-webhook-signature';
import {
  parseTonPaysV2Callback,
  TONPAYS_V2_CALLBACK_MAX_BYTES,
  verifyTonPaysV2Signature,
} from '../../apps/api/src/modules/commerce/payments/infrastructure/tonpays-v2-signature';

const ACTIVE = 'whsec_new_test_fixture';
const OLD = 'whsec_old_test_fixture';
const NOW = new Date('2026-12-12T11:11:07Z');
const AT = Math.floor(NOW.getTime() / 1000);
const APPROVED = {
  event: 'invoice.approved',
  invoice_id: 'TP-MOCKINVOICE',
  order_id: 'NX000000000000000001',
  status: 'approved',
  payer: 'customer_27',
  currency: 'IRR',
  request_amount: 2_500_000,
  final_amount: 2_509_250,
  paid_amount: 3_009_250,
  payer_fee_amount: 9250,
  merchant_fee_amount: 375_000,
  rejection: null,
  verification: null,
  created_at: '2026-12-12T14:30:23.803883+03:30',
  updated_at: '2026-12-12T14:41:07.552310+03:30',
};
const RAW = Buffer.from(JSON.stringify(APPROVED), 'utf8');
const HEADERS = {
  'X-TonPays-Event': APPROVED.event,
  'X-TonPays-Delivery': '7351846092',
  'X-TonPays-Attempt': '1',
  'X-TonPays-Invoice-Id': APPROVED.invoice_id,
};

function token(secret: string, timestamp: number, raw = RAW): string {
  return `v1=${timestampedSignatureOf(secret, String(timestamp), raw)}`;
}

function header(secret: string, timestamp = AT, raw = RAW): string {
  return `t=${timestamp},${token(secret, timestamp, raw)}`;
}

describe('TonPays V2 callback signature', () => {
  it('pins the documented standard HMAC and verifies the exact signed bytes', () => {
    const known = Buffer.from('{"a":1}', 'utf8');
    const knownHeader =
      't=1727605304,v1=455fa8919840e5944747e7a805c06f7f2e55ca3d95af7c09492ef937cb78bffe';
    expect(
      verifyTonPaysV2Signature(
        known,
        knownHeader,
        { active: 'whsec_test' },
        new Date(1727605304 * 1000),
      ),
    ).toBe(true);
    const raw = Buffer.from('{"example":"پرداخت"}', 'utf8');
    const spaced = Buffer.from('{"example": "پرداخت"}', 'utf8');
    expect(verifyTonPaysV2Signature(raw, header(ACTIVE, AT, raw), { active: ACTIVE }, NOW)).toBe(
      true,
    );
    expect(verifyTonPaysV2Signature(spaced, header(ACTIVE, AT, raw), { active: ACTIVE }, NOW)).toBe(
      false,
    );
  });

  it.each([-301, -300, -299, 0, 299, 300, 301])(
    'enforces freshness for skew of %d seconds',
    (seconds) => {
      expect(
        verifyTonPaysV2Signature(RAW, header(ACTIVE, AT + seconds), { active: ACTIVE }, NOW),
      ).toBe(Math.abs(seconds) <= 300);
    },
  );

  it('refuses a signature older than 300 seconds even within the same clock second', () => {
    const justPastBoundary = new Date(NOW.getTime() + 1);
    expect(
      verifyTonPaysV2Signature(RAW, header(ACTIVE, AT - 300), { active: ACTIVE }, justPastBoundary),
    ).toBe(false);
  });

  it('accepts multiple signatures and only an active or unexpired rotation secret', () => {
    const prior = token(OLD, AT);
    const current = token(ACTIVE, AT);
    const expires = new Date(NOW.getTime() + 1_000);
    const activeAndPrevious = { active: ACTIVE, previous: { secret: OLD, validUntil: expires } };
    expect(
      verifyTonPaysV2Signature(RAW, `t=${AT},${prior},${current}`, { active: ACTIVE }, NOW),
    ).toBe(true);
    expect(verifyTonPaysV2Signature(RAW, `t=${AT},${prior}`, activeAndPrevious, NOW)).toBe(true);
    expect(verifyTonPaysV2Signature(RAW, `t=${AT},${prior}`, activeAndPrevious, expires)).toBe(
      false,
    );
    expect(
      verifyTonPaysV2Signature(RAW, `t=${AT},${prior},${current}`, activeAndPrevious, expires),
    ).toBe(true);
  });

  it('rejects missing and malformed headers, malformed alternate signatures, and oversized payloads', () => {
    for (const invalid of [
      undefined,
      '',
      `t=0,${token(ACTIVE, AT)}`,
      `t=1e9,${token(ACTIVE, AT)}`,
      `t=${AT},t=${AT},${token(ACTIVE, AT)}`,
      `t=${AT},v1=${'z'.repeat(64)}`,
      `t=${AT},v1=${'c'.repeat(63)}`,
      `t=${AT},v1=invalid,${token(ACTIVE, AT)}`,
      `t=${AT}`,
      header(OLD),
    ]) {
      expect(verifyTonPaysV2Signature(RAW, invalid, { active: ACTIVE }, NOW)).toBe(false);
    }
    const oversized = Buffer.alloc(TONPAYS_V2_CALLBACK_MAX_BYTES + 1);
    expect(
      verifyTonPaysV2Signature(oversized, header(ACTIVE, AT, oversized), { active: ACTIVE }, NOW),
    ).toBe(false);
    expect(parseTonPaysV2Callback(oversized, HEADERS)).toBeNull();
  });
});

describe('TonPays V2 signed callback projection', () => {
  it('projects only documented fields and preserves the exact offset timestamps', () => {
    const foreign = { ...APPROVED, card_number: '0000000000000000', api_key: 'fixture' };
    const payload = Buffer.from(JSON.stringify(foreign));
    expect(parseTonPaysV2Callback(payload, HEADERS)).toEqual({
      deliveryId: '7351846092',
      attempt: 1,
      payload: APPROVED,
    });
  });

  it('checks headers against signed invoice and event including a duplicated header name', () => {
    expect(
      parseTonPaysV2Callback(RAW, { ...HEADERS, 'X-TonPays-Invoice-Id': 'TP-WRONG' }),
    ).toBeNull();
    expect(
      parseTonPaysV2Callback(RAW, { ...HEADERS, 'X-TonPays-Event': 'invoice.expired' }),
    ).toBeNull();
    expect(
      parseTonPaysV2Callback(RAW, { ...HEADERS, 'x-tonpays-event': APPROVED.event }),
    ).toBeNull();
    expect(
      parseTonPaysV2Callback(RAW, { ...HEADERS, 'X-TonPays-Delivery': ['1', '2'] }),
    ).toBeNull();
  });

  it.each([
    { currency: 'IRT' },
    { paid_amount: 500.01 },
    { request_amount: -1 },
    { request_amount: 0 },
    { final_amount: 0 },
    { merchant_fee_amount: '100' },
    { status: 'processing' },
    { updated_at: '2024-06-30T12:15:00Z' },
  ])('does not parse malformed callback values %j', (update) => {
    const raw = Buffer.from(JSON.stringify({ ...APPROVED, ...update }));
    expect(parseTonPaysV2Callback(raw, HEADERS)).toBeNull();
  });
});

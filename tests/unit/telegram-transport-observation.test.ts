import { describe, expect, it } from 'vitest';
import { observeTelegramTransportFailure } from '../../apps/api/src/infrastructure/telegram/transport-observation.js';

describe('Telegram transport observations', () => {
  it('keeps bounded allowlisted TCP information without exposing addresses or transport errors', () => {
    const error = new TypeError('fetch failed at https://example.invalid/botPRIVATE', {
      cause: new AggregateError([
        Object.assign(new Error('one address'), { code: 'ENETUNREACH', address: '2001:db8::1' }),
        Object.assign(new Error('another address'), { code: 'ETIMEDOUT', address: '192.0.2.1' }),
        Object.assign(new Error('secret text'), { code: 'PRIVATE_TOKEN', address: 'private.host' }),
      ]),
    });
    expect(observeTelegramTransportFailure(error, 'BEFORE_RESPONSE_HEADERS', 43.2, false)).toEqual({
      stage: 'BEFORE_RESPONSE_HEADERS',
      durationMs: 43,
      aborted: false,
      networkCodes: ['ENETUNREACH', 'ETIMEDOUT'],
      addressFamilies: [4, 6],
    });
  });

  it('reports abort and body stage without inferring any transport cause or family', () => {
    const error = Object.assign(new Error('private data'), { code: 'redacted' });
    Object.assign(error, { cause: error });
    expect(observeTelegramTransportFailure(error, 'RESPONSE_BODY', 10_000, true)).toEqual({
      stage: 'RESPONSE_BODY',
      durationMs: 10_000,
      aborted: true,
      networkCodes: [],
      addressFamilies: [],
    });
  });
});

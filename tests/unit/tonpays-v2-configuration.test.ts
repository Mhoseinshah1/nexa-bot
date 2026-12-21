import { describe, expect, it } from 'vitest';
import {
  LATE_CREDIT_SETTING_KEYS,
  PAYMENT_GATEWAY_DESCRIPTORS,
  paymentMethodSlugOf,
  settingDefinition,
  tonPaysV2ReturnUrlSchema,
  tonPaysV2WebOriginSchema,
} from '@nexa/contracts';

describe('TonPays V2 route configuration', () => {
  it('uses its own route, required credentials, and review policy', () => {
    expect(paymentMethodSlugOf('TONPAYS_V2')).toBe('tonpays-v2');
    expect(PAYMENT_GATEWAY_DESCRIPTORS.TONPAYS_V2).toMatchObject({
      approval: 'INQUIRY',
      conversion: { policies: ['SAME_UNIT'] },
      inquiresByOrderId: true,
      numericIdentity: true,
      requiresCredentials: true,
      webhookSecret: true,
      webhookSecretOptional: false,
      lateCreditSetting: LATE_CREDIT_SETTING_KEYS.TONPAYS_V2,
    });
    expect(settingDefinition(LATE_CREDIT_SETTING_KEYS.TONPAYS_V2).defaultValue).toBe('REVIEW');
    expect(settingDefinition(LATE_CREDIT_SETTING_KEYS.TONPAYS).defaultValue).toBe('WALLET');
    expect(settingDefinition(LATE_CREDIT_SETTING_KEYS.TONPAYS_TELEGRAM).defaultValue).toBe(
      'WALLET',
    );
  });

  it('accepts only a merchant HTTPS origin for Custom Web', () => {
    expect(tonPaysV2WebOriginSchema.parse('https://shop.example/')).toBe('https://shop.example');
    for (const value of [
      'not a URL',
      'http://shop.example',
      'https://shop.example/pay',
      'https://shop.example/?x=1',
      'https://shop.example/#pay',
      'https://account:secret@shop.example',
    ]) {
      expect(tonPaysV2WebOriginSchema.safeParse(value).success, value).toBe(false);
    }
  });

  it('accepts an HTTPS return URL and refuses userinfo', () => {
    expect(tonPaysV2ReturnUrlSchema.parse('https://shop.example/orders?source=payments')).toBe(
      'https://shop.example/orders?source=payments',
    );
    expect(tonPaysV2ReturnUrlSchema.safeParse('http://shop.example/orders').success).toBe(false);
    expect(tonPaysV2ReturnUrlSchema.safeParse('https://account@shop.example/orders').success).toBe(
      false,
    );
  });
});

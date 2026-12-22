import { readFileSync } from 'node:fs';

import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { isFirstPaidPurchase } from '../../apps/api/src/modules/commerce/ops-log/infrastructure/first-purchase-sql.js';

const commerce = new URL('../../apps/api/src/modules/commerce/', import.meta.url);

const reportingReader = 'reporting/infrastructure/drizzle-reporting.repository.ts';
const configurableFinancialReaders =
  / {2}async financial(?:Sales|Refunds)\(\n.*?(?=\n {2}async )/gsu;

const vpnOperationalReaders = [
  'campaigns/infrastructure/drizzle-campaign.repository.ts',
  'messaging/infrastructure/drizzle-customer-reminder-facts.reader.ts',
  'messaging/infrastructure/drizzle-renewal-facts.reader.ts',
  'ops-log/infrastructure/drizzle-nightly-report.reader.ts',
  'payments/infrastructure/drizzle-pending-payment-reminder.repository.ts',
  'payments/infrastructure/payment-ops-queue-sql.ts',
  'provisioning/infrastructure/drizzle-service-auto-delete.repository.ts',
  'provisioning/infrastructure/drizzle-service-auto-renew.repository.ts',
  'referrals/infrastructure/referral-reconciliation-evidence.ts',
  reportingReader,
];

describe('R0 VPN operational SQL', () => {
  it.each(vpnOperationalReaders)('scopes every order and payment source in %s', (path) => {
    const source = readFileSync(new URL(path, commerce), 'utf8');
    const vpnSource =
      path === reportingReader ? source.replace(configurableFinancialReaders, '') : source;
    const orderAndPaymentSources = [
      ...vpnSource.matchAll(/\b(?:FROM|JOIN) (?:orders|payments)\b([^\r\n]*)/gu),
    ];
    expect(orderAndPaymentSources.length).toBeGreaterThan(0);
    for (const [, suffix] of orderAndPaymentSources) {
      expect(suffix).toMatch(/^ WHERE business_domain = 'VPN'\)/u);
    }
  });

  it('keeps the two explicit financial domain readers VPN by default and tenant-bounded', () => {
    const source = readFileSync(new URL(reportingReader, commerce), 'utf8');
    const methods = [...source.matchAll(configurableFinancialReaders)];
    expect(methods).toHaveLength(2);
    for (const [method] of methods) {
      expect(method).toContain("domain: BusinessDomain = 'VPN'");
      const sources = [...method.matchAll(/\b(?:FROM|JOIN) (?:orders|payments)\b([^\r\n]*)/gu)];
      expect(sources).toHaveLength(1);
      expect(sources[0]?.[1]).toMatch(/^ WHERE business_domain = \$\{domain\}\)/u);
      expect(method).toContain('tenant_id = ${tenant(scope)}');
    }
  });

  it('scopes table sources interpolated into the reporting trends', () => {
    const source = readFileSync(
      new URL('reporting/infrastructure/drizzle-reporting.repository.ts', commerce),
      'utf8',
    );
    expect(source).not.toMatch(/from: sql`(?:orders|payments)\b/u);
    expect(source).toContain("from: sql`(SELECT * FROM orders WHERE business_domain = 'VPN') o");
  });

  it.each([
    ['drizzle-payment-attention.reader.ts', 'payments'],
    ['drizzle-payment-timeline.reader.ts', 'payments'],
    ['drizzle-payment-timeline.reader.ts', 'orders'],
  ])('scopes the Drizzle reads in %s over %s', (file, table) => {
    const source = readFileSync(new URL(`payments/infrastructure/${file}`, commerce), 'utf8');
    const predicate = `eq(${table}.businessDomain, 'VPN')`;
    const reads = source.split(`.from(${table})`).slice(1);
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) {
      const where = read.split(/\.(?:limit|groupBy|orderBy)\(/u)[0];
      if (where?.includes('.where(and(...conditions))')) {
        expect(source).toContain(predicate);
      } else {
        expect(where).toContain(predicate);
      }
    }
  });

  it('gates gateway provider leases before the worker can claim them', () => {
    const source = readFileSync(
      new URL('payments/infrastructure/drizzle-gateway-provider-request.repository.ts', commerce),
      'utf8',
    );
    expect(source).toContain("${payments.businessDomain} = 'VPN'");
    const claim = source.split('  async claim(')[1]?.split('  async claimedById(')[0];
    expect(claim).toContain('vpnRequestScope(tenantId)');
    expect(claim).toContain('.where(claimable)');
    expect(claim).toContain('.where(and(claimable,');
  });

  it('scopes both the candidate and earlier orders in the first-purchase predicate', () => {
    const { sql } = new PgDialect().sqlToQuery(isFirstPaidPurchase('o'));
    expect(sql).toContain("o.business_domain = 'VPN'");
    expect(sql).toContain("e.business_domain = 'VPN'");
  });
});

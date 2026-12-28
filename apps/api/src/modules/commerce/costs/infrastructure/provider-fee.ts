import { sql, type SQLWrapper } from 'drizzle-orm';

/** TonPays V2 reports the verified merchant charge in rial. Keep the report in sale units. */
export function tonPaysMerchantFee(amount: SQLWrapper, currency: SQLWrapper) {
  return sql`CASE ${currency}
    WHEN 'IRR' THEN ${amount}
    WHEN 'IRT' THEN ceil(${amount}::numeric / 10)::bigint
    ELSE NULL END`;
}

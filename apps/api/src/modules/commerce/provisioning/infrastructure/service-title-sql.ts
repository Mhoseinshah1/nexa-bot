import { sql } from 'drizzle-orm';

/** Display title for a service joined to its order (o) and current product (p). */
export const serviceTitleSql = sql<string>`
  CASE WHEN s.source = 'MIRZA'
         AND o.source = 'MIRZA'
         AND s.source_ref = o.source_ref
         AND s.source_ref LIKE 'invoice:_%'
         AND o.purpose = 'NEW_SERVICE'
         AND o.state = 'PAID'
         AND (o.origin = 'LEGACY_ADOPTION'
              OR (o.origin = 'LEGACY_HISTORY' AND s.state = 'TERMINATED'))
         AND p.id = s.product_id
         AND p.id = o.product_id
         AND p.audience = 'HIDDEN'
         AND p.category_id IS NULL
         AND EXISTS (
           SELECT 1
             FROM legacy_product_shapes shape
            WHERE shape.tenant_id = s.tenant_id AND shape.product_id = p.id
              AND shape.duration_days = p.duration_days AND shape.traffic_bytes = p.traffic_bytes
         )
       THEN p.title
       ELSE o.line_title
   END
`;

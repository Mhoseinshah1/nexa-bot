import { sql, type SQL } from 'drizzle-orm';

export interface KnowledgeUsageWindow {
  readonly articleId: string;
  readonly revision: number;
  readonly before: boolean;
}

export function knowledgeUsagePredicate(refs: SQL, window: KnowledgeUsageWindow): SQL {
  const identity = sql`jsonb_build_object('source', 'KNOWLEDGE', 'id', ${window.articleId}::text)`;
  if (!window.before) {
    return sql`${refs} @> jsonb_build_array(${identity} || jsonb_build_object('revision', ${window.revision}::int))`;
  }
  return sql`EXISTS (
    SELECT 1 FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(${refs}) = 'array' THEN ${refs} ELSE '[]'::jsonb END
    ) ref
    WHERE ref @> ${identity} AND jsonb_typeof(ref->'revision') = 'number'
      AND ref->'revision' < to_jsonb(${window.revision}::int)
  )`;
}

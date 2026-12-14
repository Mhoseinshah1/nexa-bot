import { desc, sql } from 'drizzle-orm';
import type { ScopeContext, SupportAiPricePut, SupportAiPriceView } from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import {
  ScopeBound,
  withSystemScopeIn,
} from '../../../../infrastructure/persistence/database-scope.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { supportAiModelPrices } from '../../../../infrastructure/persistence/schema.js';

type PriceRow = typeof supportAiModelPrices.$inferSelect;
const asMicros = (value: string | null) => (value === null ? null : BigInt(value));

@ScopeBound()
export class DrizzleSupportAiPriceRepository {
  constructor(private readonly db: Database) {}

  async list(_scope: ScopeContext): Promise<SupportAiPriceView[]> {
    const rows = await this.db
      .select()
      .from(supportAiModelPrices)
      .orderBy(desc(supportAiModelPrices.effectiveFrom), desc(supportAiModelPrices.id))
      .limit(200);
    return rows.map(priceView);
  }

  async append(
    tx: TransactionScope,
    id: string,
    effectiveFrom: Date,
    command: SupportAiPricePut,
  ): Promise<SupportAiPriceView | null> {
    const { provider, model, rates, imageInputTokens, audioMicrosPerMinute, longPrompt } = command;
    const [row] = await withSystemScopeIn(
      tx.tx,
      'append reviewed support AI price version',
      async () => {
        await tx.tx.execute(sql`SELECT set_config('nexa.reviewed_ai_price_id', ${id}, true)`);
        return tx.tx
          .insert(supportAiModelPrices)
          .values({
            id,
            provider,
            model,
            effectiveFrom,
            imageInputTokens,
            inputMicrosPerMillion: BigInt(rates.inputMicrosPerMillion),
            outputMicrosPerMillion: BigInt(rates.outputMicrosPerMillion),
            cachedInputMicrosPerMillion: asMicros(rates.cachedInputMicrosPerMillion),
            cacheWriteMicrosPerMillion: asMicros(rates.cacheWriteMicrosPerMillion),
            cacheWriteFiveMinuteMicrosPerMillion: asMicros(
              rates.cacheWriteFiveMinuteMicrosPerMillion,
            ),
            cacheWriteOneHourMicrosPerMillion: asMicros(rates.cacheWriteOneHourMicrosPerMillion),
            audioMicrosPerMinute: asMicros(audioMicrosPerMinute),
            longPromptThreshold: longPrompt?.thresholdTokens ?? null,
            longInputMicrosPerMillion: asMicros(longPrompt?.rates.inputMicrosPerMillion ?? null),
            longOutputMicrosPerMillion: asMicros(longPrompt?.rates.outputMicrosPerMillion ?? null),
            longCachedInputMicrosPerMillion: asMicros(
              longPrompt?.rates.cachedInputMicrosPerMillion ?? null,
            ),
            longCacheWriteMicrosPerMillion: asMicros(
              longPrompt?.rates.cacheWriteMicrosPerMillion ?? null,
            ),
            longCacheWriteFiveMinuteMicrosPerMillion: asMicros(
              longPrompt?.rates.cacheWriteFiveMinuteMicrosPerMillion ?? null,
            ),
            longCacheWriteOneHourMicrosPerMillion: asMicros(
              longPrompt?.rates.cacheWriteOneHourMicrosPerMillion ?? null,
            ),
          })
          .onConflictDoNothing({
            target: [
              supportAiModelPrices.provider,
              supportAiModelPrices.model,
              supportAiModelPrices.effectiveFrom,
            ],
          })
          .returning();
      },
    );
    return row === undefined ? null : priceView(row);
  }
}

function priceView(row: PriceRow): SupportAiPriceView {
  return {
    id: row.id,
    provider: row.provider as SupportAiPriceView['provider'],
    model: row.model,
    effectiveFrom: row.effectiveFrom.toISOString(),
    rates: {
      inputMicrosPerMillion: row.inputMicrosPerMillion.toString(),
      outputMicrosPerMillion: row.outputMicrosPerMillion.toString(),
      cachedInputMicrosPerMillion: row.cachedInputMicrosPerMillion?.toString() ?? null,
      cacheWriteMicrosPerMillion: row.cacheWriteMicrosPerMillion?.toString() ?? null,
      cacheWriteFiveMinuteMicrosPerMillion:
        row.cacheWriteFiveMinuteMicrosPerMillion?.toString() ?? null,
      cacheWriteOneHourMicrosPerMillion: row.cacheWriteOneHourMicrosPerMillion?.toString() ?? null,
    },
    imageInputTokens: row.imageInputTokens,
    audioMicrosPerMinute: row.audioMicrosPerMinute?.toString() ?? null,
    longPrompt:
      row.longPromptThreshold === null ||
      row.longInputMicrosPerMillion === null ||
      row.longOutputMicrosPerMillion === null
        ? null
        : {
            thresholdTokens: row.longPromptThreshold,
            rates: {
              inputMicrosPerMillion: row.longInputMicrosPerMillion.toString(),
              outputMicrosPerMillion: row.longOutputMicrosPerMillion.toString(),
              cachedInputMicrosPerMillion: row.longCachedInputMicrosPerMillion?.toString() ?? null,
              cacheWriteMicrosPerMillion: row.longCacheWriteMicrosPerMillion?.toString() ?? null,
              cacheWriteFiveMinuteMicrosPerMillion:
                row.longCacheWriteFiveMinuteMicrosPerMillion?.toString() ?? null,
              cacheWriteOneHourMicrosPerMillion:
                row.longCacheWriteOneHourMicrosPerMillion?.toString() ?? null,
            },
          },
  };
}

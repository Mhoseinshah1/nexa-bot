import type {
  ProviderFailureResult,
  ProviderHttpClient,
  ProviderHttpRequest,
} from '@nexa/contracts';
import { z } from 'zod';
import { outcomeFromStatus } from './rickpanel-protocol.js';

export const rickpanelBlockCategoriesSchema = z.array(
  z.object({
    key: z.string(),
    name: z.string(),
    assets: z.array(z.string()),
    sort_order: z.number().int(),
    admins: z.number().int().optional(),
    users: z.number().int().optional(),
  }),
);
export const rickpanelUserBlocksSchema = z.object({
  categories: z.array(z.string()),
  inherited: z.array(z.string()),
  effective: z.array(z.string()),
  cooldown: z.record(z.string(), z.number().int()).optional(),
  cooldown_s: z.number().int().optional(),
  exempt: z.boolean().optional(),
});
export const rickpanelAdminBlocksSchema = z.object({
  categories: z.array(z.string()),
  editable: z.boolean().default(true),
});

type BlocksResult<T> = { readonly ok: true; readonly value: T } | ProviderFailureResult;

export async function requestRickpanelBlocks<T>(
  auth: { readonly http: ProviderHttpClient; readonly token: string },
  path: string,
  schema: z.ZodType<T>,
  categories?: readonly string[],
): Promise<BlocksResult<T>> {
  const request: ProviderHttpRequest = {
    path,
    headers: { authorization: `Bearer ${auth.token}` },
    ...(categories === undefined
      ? { method: 'GET' }
      : { method: 'PUT', effect: 'WRITE', body: { kind: 'json', value: { categories } } }),
  };
  const response = await auth.http.send(request);
  if (!response.ok) return { ok: false, failure: response.failure, status: response.status };
  if (response.status === 403) {
    return { ok: false, failure: 'PROVIDER_REFUSED', status: 403 };
  }
  if (response.status < 200 || response.status >= 300) return outcomeFromStatus(response.status);
  let json: unknown;
  try {
    json = JSON.parse(response.bodyText);
  } catch {
    return { ok: false, failure: 'MALFORMED_RESPONSE', status: response.status };
  }
  const parsed = schema.safeParse(json);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, failure: 'MALFORMED_RESPONSE', status: response.status };
}

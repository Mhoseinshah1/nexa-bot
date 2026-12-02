import { parseArgs } from 'node:util';
import { z } from 'zod';
import { isLegacyImportKey } from '@nexa/contracts';

const uuid = z.uuid();
const reason = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((value) => !/\p{Cc}/u.test(value));
export const approvalSchema = z
  .object({
    planSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    ownerAdminId: uuid,
    reason,
    invoiceKeys: z.array(z.string().refine((key) => isLegacyImportKey('invoice', key))).min(1),
  })
  .strict()
  .refine((value) => new Set(value.invoiceKeys).size === value.invoiceKeys.length);

export function repairArgs(argv: readonly string[]) {
  const mode = z.enum(['audit', 'plan', 'apply', 'verify', 'correct', 'deferred']).parse(argv[0]);
  const { values } = parseArgs({
    args: argv.slice(1),
    options: {
      tenant: { type: 'string' },
      invoice: { type: 'string', multiple: true },
      'telegram-id': { type: 'string', multiple: true },
      panel: { type: 'string' },
      'report-dir': { type: 'string', default: '/repair' },
      plan: { type: 'string' },
      approvals: { type: 'string' },
      'candidates-extract': { type: 'string' },
      'deferred-register': { type: 'string' },
      'owner-admin-id': { type: 'string' },
      reason: { type: 'string' },
      'trial-reason': { type: 'string' },
      'include-trials': { type: 'boolean' },
      'allow-over-capacity': { type: 'string', multiple: true },
      'batch-size': { type: 'string', default: '25' },
      'service-id': { type: 'string' },
      'ack-operations': { type: 'string' },
      'running-release': { type: 'string' },
    },
  });
  const writing = mode === 'apply' || mode === 'correct';
  const tenantId = uuid.parse(values.tenant);
  const ownerAdminId = writing ? uuid.parse(values['owner-admin-id']) : null;
  const ownerReason = writing ? reason.parse(values.reason) : null;
  const planPath =
    mode === 'apply' || mode === 'verify' ? z.string().min(1).parse(values.plan) : null;
  const approvalsPath =
    mode === 'apply' || mode === 'verify' ? z.string().min(1).parse(values.approvals) : null;
  const includeTrials = values['include-trials'] === true;
  const trialReason = includeTrials ? reason.parse(values['trial-reason']) : null;
  const overCapacity = new Map<string, number>();
  for (const grant of values['allow-over-capacity'] ?? []) {
    const [panel, count, extra] = grant.split(':');
    if (extra !== undefined || overCapacity.has(panel ?? ''))
      throw new Error('Invalid capacity grant.');
    overCapacity.set(uuid.parse(panel), z.coerce.number().int().positive().parse(count));
  }
  const filters = {
    invoiceKeys: z
      .array(z.string().refine((key) => isLegacyImportKey('invoice', key)))
      .parse(values.invoice ?? []),
    telegramIds: z
      .array(z.string().regex(/^[1-9][0-9]{0,18}$/u))
      .parse(values['telegram-id'] ?? []),
    panelId: uuid.optional().parse(values.panel),
  };
  if (
    (mode === 'apply' || mode === 'verify' || mode === 'correct') &&
    (filters.invoiceKeys.length || filters.telegramIds.length || filters.panelId !== undefined)
  ) {
    throw new Error('Use filters when generating the plan.');
  }
  return {
    mode,
    tenantId,
    ownerAdminId,
    ownerReason,
    planPath,
    approvalsPath,
    includeTrials,
    trialReason,
    overCapacity,
    filters,
    reportDir: values['report-dir'],
    candidatesExtract: values['candidates-extract'],
    deferredRegister: values['deferred-register'],
    batchSize: z.coerce.number().int().min(1).max(500).parse(values['batch-size']),
    serviceId: mode === 'correct' ? uuid.parse(values['service-id']) : null,
    acknowledgedOperations: uuid.array().parse(values['ack-operations']?.split(',') ?? []),
    runningRelease: writing
      ? z
          .string()
          .regex(/^v?\d+\.\d+\.\d+$/u)
          .parse(values['running-release'])
      : null,
  };
}

export type RepairArgs = ReturnType<typeof repairArgs>;

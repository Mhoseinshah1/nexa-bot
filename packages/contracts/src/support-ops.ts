import { z } from 'zod';

/**
 * Conversational support operations: durable instructions, target aliases, administrator
 * sessions, reviewed proposals, incident reminders, affected customers and approved
 * follow-up. Incidents describe facts, instructions govern behaviour, knowledge holds
 * approved guides and customer history stays private. No record here is ever written by a
 * model: a model may only suggest an interpretation, which the server resolves, previews
 * and applies after an administrator confirms it.
 */

// --- instructions -------------------------------------------------------------------------

export const SUPPORT_INSTRUCTION_KINDS = ['SAY', 'ASK_FIRST', 'AVOID', 'PREFER', 'STYLE'] as const;
export type SupportInstructionKind = (typeof SUPPORT_INSTRUCTION_KINDS)[number];
/** Hard rules are enforced in retrieval and in the final output. The others are preferences. */
export const SUPPORT_HARD_INSTRUCTION_KINDS: readonly SupportInstructionKind[] = [
  'SAY',
  'ASK_FIRST',
  'AVOID',
];
export const SUPPORT_INSTRUCTION_LIFETIMES = ['INCIDENT', 'UNTIL', 'PERMANENT'] as const;
export type SupportInstructionLifetime = (typeof SUPPORT_INSTRUCTION_LIFETIMES)[number];
export const SUPPORT_INSTRUCTION_STATES = ['ACTIVE', 'WITHDRAWN', 'REPLACED'] as const;
export type SupportInstructionState = (typeof SUPPORT_INSTRUCTION_STATES)[number];
export const SUPPORT_INSTRUCTION_TEXT_MAX = 400;

export const supportTargetSchema = z
  .object({
    kind: z.enum(['PANEL', 'LOCATION', 'PRODUCT', 'GATEWAY']),
    ref: z.string().min(1).max(64),
  })
  .strict();
export type SupportTarget = z.infer<typeof supportTargetSchema>;

export const supportInstructionScopeSchema = z
  .object({
    targets: z.array(supportTargetSchema).max(50),
    networks: z.array(z.string().max(24)).max(10),
    platforms: z.array(z.string().max(32)).max(8),
    apps: z.array(z.string().max(32)).max(20),
    countries: z.array(z.string().max(8)).max(20),
    topics: z.array(z.string().max(40)).max(8),
  })
  .strict();
export type SupportInstructionScope = z.infer<typeof supportInstructionScopeSchema>;
export const EMPTY_INSTRUCTION_SCOPE: SupportInstructionScope = {
  targets: [],
  networks: [],
  platforms: [],
  apps: [],
  countries: [],
  topics: [],
};

// --- aliases and groups -------------------------------------------------------------------

export const SUPPORT_ALIAS_MAX_TARGETS = 50;
export const SUPPORT_ALIAS_STATES = ['ACTIVE', 'REMOVED'] as const;

// --- administrator sessions and proposals ---------------------------------------------------

export const SUPPORT_ADMIN_CHANNELS = ['WEB', 'TELEGRAM'] as const;
export type SupportAdminChannel = (typeof SUPPORT_ADMIN_CHANNELS)[number];
export const SUPPORT_ADMIN_SESSION_IDLE_MS = 30 * 60_000;
export const SUPPORT_ADMIN_TURN_RETENTION_MS = 30 * 24 * 3600_000;
export const SUPPORT_ADMIN_CONTEXT_TURNS = 10;
export const SUPPORT_ADMIN_MAX_REQUESTS = 5;
export const SUPPORT_PROPOSAL_TTL_MS = 5 * 60_000;
export const SUPPORT_PROPOSAL_STATES = [
  'PENDING',
  'APPLYING',
  'CONFIRMED',
  'CANCELLED',
  'SUPERSEDED',
] as const;
export type SupportProposalState = (typeof SUPPORT_PROPOSAL_STATES)[number];
export const SUPPORT_INTERPRETATION_STATES = ['QUEUED', 'RUNNING', 'DONE', 'FAILED'] as const;
export type SupportInterpretationState = (typeof SUPPORT_INTERPRETATION_STATES)[number];

// --- incident reminders, affected customers and follow-up -------------------------------------

export const INCIDENT_SNOOZE_MINUTES = [30, 60, 180] as const;
export const INCIDENT_REVIEW_ACTIONS = ['STILL_ACTIVE', 'SNOOZE'] as const;

export const INCIDENT_CUSTOMER_STATES = [
  'PENDING',
  'POSSIBLE',
  'WAITING',
  'RECOVERED',
  'HUMAN_OWNED',
] as const;
export type IncidentCustomerState = (typeof INCIDENT_CUSTOMER_STATES)[number];
export const INCIDENT_CUSTOMER_SOURCES = ['REPLY', 'OVERDUE_INTAKE', 'OPERATOR', 'REPORT'] as const;
export type IncidentCustomerSource = (typeof INCIDENT_CUSTOMER_SOURCES)[number];
export const SUPPORT_THREAD_CHANNELS = ['BUSINESS', 'TICKET'] as const;
export type SupportThreadChannel = (typeof SUPPORT_THREAD_CHANNELS)[number];

export const INCIDENT_FOLLOWUP_STATES = [
  'PREVIEW',
  'RUNNING',
  'STOPPED',
  'COMPLETED',
  'CANCELLED',
  'EXPIRED',
] as const;
export type IncidentFollowupState = (typeof INCIDENT_FOLLOWUP_STATES)[number];
export const INCIDENT_FOLLOWUP_RECIPIENT_STATES = [
  'FROZEN',
  'QUEUED',
  'SENT',
  'SUPPRESSED',
  'FAILED',
  'UNKNOWN',
] as const;
export type IncidentFollowupRecipientState = (typeof INCIDENT_FOLLOWUP_RECIPIENT_STATES)[number];
export const INCIDENT_FOLLOWUP_EXCLUSIONS = [
  'NOT_INFORMED',
  'RECOVERED',
  'HUMAN_OWNED',
  'OPTED_OUT',
  'BLOCKED',
  'THREAD_CLOSED',
  'WINDOW_CLOSED',
  'NEW_MESSAGE',
  'CHANNEL_UNAVAILABLE',
  'AUTOMATION_OFF',
  'ALREADY_TOLD',
  'OTHER_INCIDENT',
  'INCIDENT_CHANGED',
  'SERVICE_CHANGED',
  'PERMISSION_LOST',
  'CANCELLED',
] as const;
export type IncidentFollowupExclusion = (typeof INCIDENT_FOLLOWUP_EXCLUSIONS)[number];
/** Telegram's own reply window on a Business conversation. */
export const BUSINESS_REPLY_WINDOW_MS = 24 * 3600_000;

// --- settings -----------------------------------------------------------------------------

export const SUPPORT_OPS_SETTING_KEYS = {
  adminAi: 'support.ops.admin_ai_enabled',
  adminAiShadow: 'support.ops.admin_ai_shadow_enabled',
  adminAiDaily: 'support.ops.admin_ai_daily_micros',
  adminAiMonthly: 'support.ops.admin_ai_monthly_micros',
  automationPaused: 'support.ops.automation_paused',
  followup: 'support.ops.incident_followup_enabled',
  followupWindow: 'support.ops.incident_followup_window_minutes',
  followupSecondCount: 'support.ops.incident_followup_second_count',
  overdueDigest: 'support.ops.overdue_digest_enabled',
  clusterHint: 'support.ops.cluster_suggestion_enabled',
} as const;

// --- HTTP ---------------------------------------------------------------------------------

export const SUPPORT_OPS_ROUTES = {
  overview: '/support/operations',
  turn: '/support/operations/turn',
  request: (id: string) => `/support/operations/requests/${id}`,
  cancel: (token: string) => `/support/operations/proposals/${token}/cancel`,
  instructions: '/support/operations/instructions',
  withdraw: (id: string) => `/support/operations/instructions/${id}/withdraw`,
  aliases: '/support/operations/aliases',
  removeAlias: (id: string) => `/support/operations/aliases/${id}/remove`,
  review: (id: string) => `/support/operations/incidents/${id}/review`,
  affected: (id: string) => `/support/operations/incidents/${id}/affected`,
  linkCustomer: (id: string) => `/support/operations/incidents/${id}/affected/link`,
  followupPreview: (id: string) => `/support/operations/incidents/${id}/followup/preview`,
  followup: (id: string) => `/support/operations/followups/${id}`,
  followupApprove: (id: string) => `/support/operations/followups/${id}/approve`,
  followupCancel: (id: string) => `/support/operations/followups/${id}/cancel`,
  report: '/support/operations/report',
  why: (channel: string, thread: string) => `/support/operations/why/${channel}/${thread}`,
  simulate: '/support/operations/simulate',
} as const;

export const opsTurnSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('ASK'),
      text: z.string().trim().min(1).max(1500),
      /** Opaque token of one server-offered choice. Never a database identifier to trust. */
      choice: z.uuid().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('CONFIRM'),
      token: z.uuid(),
      count: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z.object({ kind: z.literal('CANCEL'), token: z.uuid() }).strict(),
]);
export type OpsTurn = z.infer<typeof opsTurnSchema>;
export const opsTurnRequestSchema = z.object({ tenantId: z.uuid(), turn: opsTurnSchema }).strict();

export const opsPreviewSectionSchema = z.object({
  title: z.string(),
  understood: z.string(),
  included: z.array(z.string()),
  excluded: z.array(z.string()),
  customerText: z.string().nullable(),
  lifetime: z.string().nullable(),
  reviewAt: z.string().nullable(),
  services: z.number().int().nonnegative().nullable(),
  conversations: z.number().int().nonnegative().nullable(),
  sends: z.string(),
  sample: z.string().nullable(),
  conflicts: z.array(z.string()),
  before: z.string().nullable(),
  after: z.string().nullable(),
});
export type OpsPreviewSection = z.infer<typeof opsPreviewSectionSchema>;
export const opsReplySchema = z.object({
  store: z.string(),
  text: z.string(),
  preview: z.array(opsPreviewSectionSchema).optional(),
  /** Every clause the server could not turn into part of the preview: «استفاده نشد». */
  unused: z.array(z.string()).optional(),
  choices: z.array(z.object({ id: z.string(), label: z.string() })).optional(),
  proposal: z
    .object({
      token: z.uuid(),
      expiresAt: z.iso.datetime(),
      needsCount: z.number().int().nonnegative().optional(),
    })
    .optional(),
  /** A model interpretation is running in the assistant process. Poll with this id. */
  pending: z.uuid().optional(),
  link: z.string().optional(),
});
export type OpsReply = z.infer<typeof opsReplySchema>;
export const opsRequestResultSchema = z.object({
  done: z.boolean(),
  reply: opsReplySchema.nullable(),
});

export const opsOverviewSchema = z.object({
  tenantId: z.uuid(),
  store: z.string(),
  enabled: z.boolean(),
  adminAi: z.boolean(),
  automationPaused: z.boolean(),
  counts: z.object({
    incidents: z.number().int(),
    reviewDue: z.number().int(),
    instructions: z.number().int(),
    pending: z.number().int(),
    waiting: z.number().int(),
  }),
  incidents: z.array(
    z.object({
      id: z.uuid(),
      title: z.string(),
      version: z.number().int(),
      reviewAt: z.iso.datetime().nullable(),
      due: z.boolean(),
      waiting: z.number().int(),
    }),
  ),
  budget: z
    .object({
      dayMicros: z.string(),
      dayLimitMicros: z.string(),
      monthMicros: z.string(),
      monthLimitMicros: z.string(),
      warning: z.boolean(),
      /** Sentences both read, and how many they read alike. Null while the comparison is off. */
      shadow: z
        .object({
          compared: z.number().int().nonnegative(),
          agreed: z.number().int().nonnegative(),
        })
        .nullable(),
    })
    .nullable(),
  turns: z.array(
    z.object({ role: z.enum(['ADMIN', 'ASSISTANT']), text: z.string(), at: z.iso.datetime() }),
  ),
  suggestion: z.string().nullable(),
});
export type OpsOverview = z.infer<typeof opsOverviewSchema>;

export const instructionViewSchema = z.object({
  id: z.uuid(),
  kind: z.enum(SUPPORT_INSTRUCTION_KINDS),
  hard: z.boolean(),
  text: z.string(),
  terms: z.array(z.string()),
  scope: z.string(),
  lifetime: z.enum(SUPPORT_INSTRUCTION_LIFETIMES),
  lifetimeText: z.string(),
  state: z.enum([...SUPPORT_INSTRUCTION_STATES, 'ENDED']),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
});
export type InstructionView = z.infer<typeof instructionViewSchema>;
export const instructionListSchema = z.object({ instructions: z.array(instructionViewSchema) });

export const aliasViewSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  targets: z.array(z.string()),
  version: z.number().int(),
});
export type AliasView = z.infer<typeof aliasViewSchema>;
export const aliasListSchema = z.object({
  aliases: z.array(aliasViewSchema),
  options: z.array(z.object({ kind: z.string(), ref: z.string(), label: z.string() })),
});
export const aliasCreateSchema = z
  .object({
    idempotencyKey: z.string().min(1).max(200),
    name: z.string().trim().min(2).max(60),
    targets: z.array(supportTargetSchema).min(1).max(SUPPORT_ALIAS_MAX_TARGETS),
  })
  .strict();
export const versionedActionSchema = z
  .object({
    idempotencyKey: z.string().min(1).max(200),
    expectedVersion: z.number().int().positive(),
  })
  .strict();
export const incidentReviewSchema = z
  .object({
    idempotencyKey: z.string().min(1).max(200),
    expectedVersion: z.number().int().positive(),
    action: z.enum(INCIDENT_REVIEW_ACTIONS),
    minutes: z.union([z.literal(30), z.literal(60), z.literal(180)]).optional(),
  })
  .strict();
export type IncidentReviewCommand = z.infer<typeof incidentReviewSchema>;

export const affectedCustomerViewSchema = z.object({
  customerId: z.uuid(),
  label: z.string(),
  channel: z.enum(SUPPORT_THREAD_CHANNELS),
  state: z.enum([
    'PENDING',
    'POSSIBLE',
    'WAITING',
    'NOTIFIED',
    'RECOVERED',
    'HUMAN_OWNED',
    'OPTED_OUT',
    'UNAVAILABLE',
    'FAILED',
    'UNKNOWN',
  ]),
  informedAt: z.iso.datetime().nullable(),
});
export const affectedListSchema = z.object({
  customers: z.array(affectedCustomerViewSchema),
  counts: z.record(z.string(), z.number().int()),
  /** Similar earlier reports. Always separate and never selected. */
  earlier: z.number().int(),
});
export type AffectedList = z.infer<typeof affectedListSchema>;
export const linkCustomerSchema = z
  .object({
    idempotencyKey: z.string().min(1).max(200),
    channel: z.enum(SUPPORT_THREAD_CHANNELS),
    threadId: z.uuid(),
  })
  .strict();

export const followupViewSchema = z.object({
  id: z.uuid(),
  incidentId: z.uuid(),
  state: z.enum(INCIDENT_FOLLOWUP_STATES),
  text: z.string(),
  recipients: z.number().int(),
  byChannel: z.record(z.string(), z.number().int()),
  excluded: z.array(
    z.object({ reason: z.enum(INCIDENT_FOLLOWUP_EXCLUSIONS), count: z.number().int() }),
  ),
  secondCount: z.boolean(),
  startBy: z.iso.datetime().nullable(),
  expiresAt: z.iso.datetime(),
  results: z.object({
    queued: z.number().int(),
    sent: z.number().int(),
    suppressed: z.number().int(),
    failed: z.number().int(),
    unknown: z.number().int(),
  }),
});
export type FollowupView = z.infer<typeof followupViewSchema>;
export const followupPreviewRequestSchema = z
  .object({ text: z.string().trim().min(5).max(900).optional() })
  .strict();
export const followupApproveSchema = z
  .object({
    idempotencyKey: z.string().min(1).max(200),
    count: z.number().int().nonnegative().optional(),
  })
  .strict();

export const opsReportSchema = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  topics: z.array(z.object({ topic: z.string(), count: z.number().int() })),
  channels: z.array(
    z.object({
      channel: z.string(),
      conversations: z.number().int(),
      replies: z.number().int(),
      handoffs: z.number().int(),
      repeated: z.number().int(),
      errors: z.number().int(),
      medianSeconds: z.number().nullable(),
    }),
  ),
  recovered: z.number().int(),
  waiting: z.number().int(),
  gaps: z.number().int(),
  costMicros: z.string().nullable(),
  pricedCalls: z.number().int(),
  calls: z.number().int(),
  sample: z.number().int(),
});
export type OpsReport = z.infer<typeof opsReportSchema>;
export const opsReportQuerySchema = z
  .object({ days: z.coerce.number().int().min(1).max(90).default(1) })
  .strict();

export const opsSimulationSchema = z
  .object({
    service: z.enum(['HEALTHY', 'EXPIRED', 'EXHAUSTED', 'STALE_USAGE', 'TWO_SERVICES']),
    incident: z.enum(['NONE', 'ACTIVE', 'OVERDUE', 'RESOLVED']),
    turns: z.array(z.string().trim().min(1).max(500)).min(1).max(10),
    /** An active or proposed instruction to compare with the current answer. */
    instruction: z
      .object({
        kind: z.enum(SUPPORT_INSTRUCTION_KINDS),
        text: z.string().trim().min(2).max(SUPPORT_INSTRUCTION_TEXT_MAX),
      })
      .strict()
      .optional(),
  })
  .strict();
export type OpsSimulation = z.infer<typeof opsSimulationSchema>;
export const opsSimulationResultSchema = z.array(
  z.object({
    current: z.object({ action: z.string(), text: z.string(), because: z.array(z.string()) }),
    proposed: z
      .object({ action: z.string(), text: z.string(), because: z.array(z.string()) })
      .nullable(),
  }),
);

export const opsWhySchema = z.object({
  found: z.boolean(),
  decision: z.string().nullable(),
  topic: z.string().nullable(),
  outcome: z.string().nullable(),
  reason: z.string().nullable(),
  incidents: z.array(z.string()),
  instructions: z.array(z.string()),
  knowledge: z.array(z.object({ id: z.uuid(), title: z.string(), version: z.number().int() })),
  provider: z.boolean(),
  at: z.iso.datetime().nullable(),
  note: z.string(),
});
export type OpsWhy = z.infer<typeof opsWhySchema>;

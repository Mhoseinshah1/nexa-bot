import { z } from 'zod';

/**
 * RickPanel inside the NEXA support workspace. Every capability is separately opted in and
 * off until an administrator configures it. The remote API shapes follow the supplied
 * per-account OpenAPI extract; they are a contract to check, not proof of a live panel.
 */

export const SERVICE_DELIVERY_CHOICES = ['LINK', 'PHRASE', 'BOTH'] as const;
export type ServiceDeliveryChoice = (typeof SERVICE_DELIVERY_CHOICES)[number];
export const EMERGENCY_RECHARGE_MODES = ['OFF', 'STAFF', 'AUTOMATIC'] as const;
export type EmergencyRechargeMode = (typeof EMERGENCY_RECHARGE_MODES)[number];
export const EMERGENCY_GRANT_STATES = ['REQUESTED', 'CONFIRMED', 'DENIED', 'UNCERTAIN'] as const;
export type EmergencyGrantState = (typeof EMERGENCY_GRANT_STATES)[number];

export const RICKPANEL_IDENTITY_STATES = [
  'VERIFIED',
  'MISSING',
  'AMBIGUOUS',
  'STALE',
  'UNLINKED',
] as const;
export type RickpanelIdentityState = (typeof RICKPANEL_IDENTITY_STATES)[number];
export const RICKPANEL_REMOTE_STATUSES = ['open', 'closed', 'unavailable'] as const;
export const RICKPANEL_REPLY_STATES = [
  'PENDING',
  'SENDING',
  'SENT',
  'DROPPED',
  'FAILED',
  'UNKNOWN',
] as const;
export type RickpanelReplyState = (typeof RICKPANEL_REPLY_STATES)[number];

export const RICKPANEL_DRAFT_STATES = ['QUEUED', 'READY', 'FAILED'] as const;

/** How often the worker looks for a due desk or a waiting reply. Each panel has its own clock. */
export const RICKPANEL_SUPPORT_INTERVAL_MS = 10_000;

/** Limits stated by the supplied contract. Local policy may only be stricter. */
export const RICKPANEL_TICKET_TEXT_MAX = 4000;
export const RICKPANEL_TICKET_FILES_MAX = 3;
export const RICKPANEL_TICKET_FILE_BYTES_MAX = 2 * 1024 * 1024;
export const RICKPANEL_TICKET_FILE_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  log: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
};

export const rickpanelSupportConfigSchema = z
  .object({
    syncEnabled: z.boolean(),
    assistEnabled: z.boolean(),
    autoReplyEnabled: z.boolean(),
    wordsEnabled: z.boolean(),
    deliveryChoice: z.enum(SERVICE_DELIVERY_CHOICES),
    emergencyMode: z.enum(EMERGENCY_RECHARGE_MODES),
  })
  .strict();
export type RickpanelSupportConfig = z.infer<typeof rickpanelSupportConfigSchema>;
export const DEFAULT_RICKPANEL_SUPPORT_CONFIG: RickpanelSupportConfig = {
  syncEnabled: false,
  assistEnabled: false,
  autoReplyEnabled: false,
  wordsEnabled: false,
  deliveryChoice: 'LINK',
  emergencyMode: 'OFF',
};
export const rickpanelSupportConfigCommandSchema = z
  .object({
    idempotencyKey: z.string().min(1).max(200),
    expectedVersion: z.number().int().nonnegative(),
    config: rickpanelSupportConfigSchema,
    /** Full sync marks remote tickets read. It cannot be enabled without this. */
    acknowledgeReadSideEffect: z.boolean(),
  })
  .strict();
export const rickpanelSupportConfigViewSchema = z.object({
  panelId: z.uuid(),
  panelName: z.string(),
  version: z.number().int().nonnegative(),
  config: rickpanelSupportConfigSchema,
  lastSyncAt: z.iso.datetime().nullable(),
  lastError: z.string().nullable(),
  nextSyncAt: z.iso.datetime().nullable(),
});
export const rickpanelSupportConfigListSchema = z.object({
  panels: z.array(rickpanelSupportConfigViewSchema),
});
export type RickpanelSupportConfigView = z.infer<typeof rickpanelSupportConfigViewSchema>;

export const rickpanelAttachmentSchema = z.object({
  id: z.number().int().positive(),
  filename: z.string().max(255),
  contentType: z.string().max(120),
  size: z.number().int().nonnegative(),
  /** False for a type or size local policy refuses. It is never fetched or shown. */
  allowed: z.boolean(),
});
export type RickpanelAttachment = z.infer<typeof rickpanelAttachmentSchema>;
export const rickpanelTicketItemSchema = z.object({
  id: z.uuid(),
  panelId: z.uuid(),
  panelName: z.string(),
  remoteId: z.number().int().positive(),
  subject: z.string(),
  username: z.string().nullable(),
  identity: z.enum(RICKPANEL_IDENTITY_STATES),
  ticketId: z.uuid().nullable(),
  ticketNumber: z.string().nullable(),
  serviceId: z.uuid().nullable(),
  status: z.enum(RICKPANEL_REMOTE_STATUSES),
  unread: z.boolean(),
  lastActivityAt: z.iso.datetime(),
  lastSender: z.enum(['CUSTOMER', 'STAFF', 'ASSISTANT']).nullable(),
  owner: z.enum(['AI', 'HUMAN', 'NONE']),
  syncError: z.string().nullable(),
  failedReplies: z.number().int().nonnegative(),
});
export type RickpanelTicketItem = z.infer<typeof rickpanelTicketItemSchema>;
export const rickpanelTicketListSchema = z.object({
  tickets: z.array(rickpanelTicketItemSchema),
  nextCursor: z.string().nullable(),
});
export const rickpanelTicketDetailSchema = z.object({
  ticket: rickpanelTicketItemSchema,
  /** The AI's suggestion. `current` is false once the customer has written again. */
  draft: z
    .object({
      state: z.enum(RICKPANEL_DRAFT_STATES),
      body: z.string().nullable(),
      current: z.boolean(),
    })
    .nullable(),
  assistEnabled: z.boolean(),
  automatic: z.boolean(),
  /** Whether support may ask the panel for the one-time emergency recharge here. */
  emergency: z.boolean(),
  messages: z.array(
    z.object({
      id: z.uuid(),
      sender: z.enum(['CUSTOMER', 'STAFF', 'ASSISTANT']),
      body: z.string(),
      at: z.iso.datetime(),
      state: z.enum(RICKPANEL_REPLY_STATES).nullable(),
      attachments: z.array(rickpanelAttachmentSchema),
    }),
  ),
});
export type RickpanelTicketDetail = z.infer<typeof rickpanelTicketDetailSchema>;
export const rickpanelTicketQuerySchema = z
  .object({
    status: z.enum(['open', 'closed', 'waiting', 'attention']).optional(),
    panelId: z.uuid().optional(),
    search: z.string().trim().max(80).optional(),
    cursor: z.string().max(120).optional(),
  })
  .strict();
export const rickpanelReplySchema = z
  .object({
    idempotencyKey: z.string().min(1).max(200),
    body: z.string().trim().min(1).max(RICKPANEL_TICKET_TEXT_MAX),
  })
  .strict();
export const rickpanelActionSchema = z
  .object({
    idempotencyKey: z.string().min(1).max(200),
    action: z.enum(['CLOSE', 'REOPEN', 'TAKE_OVER', 'RETURN_TO_AI', 'MARK_READ']),
  })
  .strict();
export const rickpanelLinkSchema = z
  .object({ idempotencyKey: z.string().min(1).max(200), serviceId: z.uuid() })
  .strict();
export const emergencyGrantRequestSchema = z
  .object({ idempotencyKey: z.string().min(1).max(200), confirm: z.literal(true) })
  .strict();
/** Why a grant was not confirmed. Codes only; a panel's own words are never passed on. */
export const EMERGENCY_RESULT_CODES = [
  'GRANTED',
  'OFF',
  'NOT_OWNED',
  'IDENTITY_UNCONFIRMED',
  'NOT_ELIGIBLE',
  'ELIGIBILITY_UNKNOWN',
  'STATE_NOT_ELIGIBLE',
  'ALREADY_USED',
  'IN_PROGRESS',
  'REFUSED',
  'RATE_LIMITED',
  'UNAVAILABLE',
  'UNCONFIRMED',
] as const;
export type EmergencyResultCode = (typeof EMERGENCY_RESULT_CODES)[number];
export const emergencyGrantResultSchema = z.object({
  state: z.enum(EMERGENCY_GRANT_STATES),
  code: z.enum(EMERGENCY_RESULT_CODES),
  /** Ready customer wording. Support sends it; the activation never sends it by itself. */
  customerText: z.string().nullable(),
});
export type EmergencyGrantResult = z.infer<typeof emergencyGrantResultSchema>;

export const RICKPANEL_SUPPORT_ROUTES = {
  configs: '/rickpanel-support/panels',
  config: (panelId: string) => `/rickpanel-support/panels/${panelId}`,
  tickets: '/rickpanel-support/tickets',
  ticket: (id: string) => `/rickpanel-support/tickets/${id}`,
  reply: (id: string) => `/rickpanel-support/tickets/${id}/reply`,
  draft: (id: string) => `/rickpanel-support/tickets/${id}/draft`,
  action: (id: string) => `/rickpanel-support/tickets/${id}/action`,
  link: (id: string) => `/rickpanel-support/tickets/${id}/link`,
  attachment: (id: string, attachment: number) =>
    `/rickpanel-support/tickets/${id}/attachments/${String(attachment)}`,
  emergency: (serviceId: string) => `/rickpanel-support/services/${serviceId}/emergency`,
} as const;

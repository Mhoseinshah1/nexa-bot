import type { LegacyServiceReviewState, VpnAttachRefusal } from '@nexa/contracts';

/** One archived invoice of this shop that holds the account's name. */
export interface LegacyNameHolder {
  readonly invoiceKey: string;
  readonly archiveId: string;
  readonly checksum: string;
  /** The legacy `id_user`: a Telegram id. */
  readonly ownerId: string | null;
  readonly live: boolean;
  /** Its owner is a user of the same import, its key has the known shape, and it is no test. */
  readonly proven: boolean;
  /** Null when the import made no service candidate of it. */
  readonly reviewState: LegacyServiceReviewState | null;
  readonly mappedPanelId: string | null;
}

export interface LegacyNameSource {
  readonly invoiceKey: string;
  readonly archiveId: string;
  readonly checksum: string;
}

export type LegacyNameClaim =
  | { readonly kind: 'LEGACY'; readonly source: LegacyNameSource }
  | { readonly kind: 'REFUSED'; readonly reason: VpnAttachRefusal };

/**
 * Whose account the archive says this is, and whether that settles it for the customer chosen.
 *
 * The name alone never does. It is attached only to the one invoice that belongs to this
 * customer's own Telegram id, with no live invoice of anybody else's unsettled for the same name
 * (the rule `legacyOwnershipClaimantsSettled` applies to an approved adoption), on the panel the
 * import mapped it to where it mapped one, and where no person or run has decided otherwise.
 */
export function legacyClaim(
  holders: readonly LegacyNameHolder[],
  telegramUserId: string | null,
  panelId: string,
): LegacyNameClaim {
  const refused = (reason: VpnAttachRefusal) => ({ kind: 'REFUSED', reason }) as const;
  const mine = holders.filter(
    ({ ownerId, proven }) => proven && telegramUserId !== null && ownerId === telegramUserId,
  );
  const rivals = holders.filter(
    (one) => !mine.includes(one) && one.live && one.reviewState !== 'KEPT_AS_HISTORY',
  );
  if (mine.length === 0) return refused('LEGACY_OTHER_OWNER');
  if (rivals.length > 0) return refused('LEGACY_AMBIGUOUS');
  const live = mine.filter((one) => one.live);
  const [source, ...others] = live.length === 0 ? mine : live;
  if (source === undefined || others.length > 0) return refused('LEGACY_AMBIGUOUS');
  if (source.reviewState === 'KEPT_AS_HISTORY' || source.reviewState === 'ADOPTING') {
    return refused('LEGACY_REVIEW');
  }
  if (source.mappedPanelId !== null && source.mappedPanelId !== panelId) {
    return refused('LEGACY_OTHER_PANEL');
  }
  const { invoiceKey, archiveId, checksum } = source;
  return { kind: 'LEGACY', source: { invoiceKey, archiveId, checksum } };
}

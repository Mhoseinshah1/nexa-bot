import { createHash } from 'node:crypto';
import {
  SUPPORT_AI_VISION_MAX_BYTES,
  SUPPORT_AI_VISION_MAX_IMAGES,
  SUPPORT_AI_VISION_MAX_TOTAL_BYTES,
  type Clock,
  type SupportAiProviderStep,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { SupportAiImage, SupportAiMessage } from './ports.js';
import {
  beginReviewedProviderEgress,
  isAdmittedReviewAttempt,
  type PricedReviewAttempt,
} from './support-ai-budget-attempt.service.js';

/** Foreign references never appear in the provider payload. */
export interface ReviewedImageSource {
  readonly channel: 'BUSINESS' | 'TICKET';
  readonly threadId: string;
  readonly messageId: string;
  readonly customerId: string;
  readonly botInstanceId: string;
  readonly revision: string;
  readonly controlEpoch: number;
  readonly attachmentReferenceSha256: string;
}

interface ExactImageDigest {
  readonly sha256: string;
  readonly byteSize: number;
}

export interface ReviewedImageSelection {
  readonly source: ReviewedImageSource;
  readonly image: SupportAiImage;
}

export interface ReviewedImageLookup {
  readonly channel: ReviewedImageSource['channel'];
  readonly threadId: string;
  readonly messageId: string;
}

export interface ReviewedImageReference {
  readonly source: ReviewedImageSource;
  readonly fileId: string;
  readonly fileSize: bigint | null;
}

export interface ReviewedImagePolicy {
  readonly configVersion: number;
  readonly consentRevision: string;
  readonly step: SupportAiProviderStep;
}

export interface ReviewedImagePreview
  extends ReviewedImageSource, ExactImageDigest, ReviewedImagePolicy {
  readonly reviewId: string;
  readonly adminId: string;
  readonly sessionId: string;
  readonly previewedAt: Date;
  readonly expiresAt: Date;
}

export interface StoredReviewedImage extends ReviewedImagePreview {
  readonly approvedAt: Date | null;
  readonly spentAt: Date | null;
  readonly spendCount: number;
}

export function sameReviewedImageSource(
  left: ReviewedImageSource,
  right: ReviewedImageSource,
): boolean {
  return (
    left.channel === right.channel &&
    left.threadId === right.threadId &&
    left.messageId === right.messageId &&
    left.customerId === right.customerId &&
    left.botInstanceId === right.botInstanceId &&
    left.revision === right.revision &&
    left.controlEpoch === right.controlEpoch &&
    left.attachmentReferenceSha256 === right.attachmentReferenceSha256
  );
}

export function sameReviewedImagePolicy(
  left: ReviewedImagePolicy,
  right: ReviewedImagePolicy,
): boolean {
  return (
    left.configVersion === right.configVersion &&
    left.consentRevision === right.consentRevision &&
    left.step.provider === right.step.provider &&
    left.step.model === right.step.model
  );
}

export interface ReviewedImageDispatch {
  readonly jobId: string;
  readonly configVersion: number;
  readonly consentRevision: string;
  readonly step: SupportAiProviderStep;
  readonly attempt: PricedReviewAttempt;
  readonly sources: readonly (ReviewedImageSource & ExactImageDigest)[];
}

export interface ReviewedImageDispatchStore {
  /** Check every live source and atomically spend every review, or change nothing. */
  consumeReviewedImages(
    scope: TenantContext,
    dispatch: ReviewedImageDispatch,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;
}

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxEncodedBytes = Math.ceil(SUPPORT_AI_VISION_MAX_BYTES / 3) * 4;

/** The canonical transport bytes, after local normalization and before any external request. */
export function normalizedImageDigest(image: SupportAiImage): ExactImageDigest | null {
  if (
    image.mediaType !== 'image/png' ||
    image.base64.length === 0 ||
    image.base64.length > maxEncodedBytes
  )
    return null;
  const bytes = Buffer.from(image.base64, 'base64');
  if (
    bytes.length > SUPPORT_AI_VISION_MAX_BYTES ||
    !bytes.subarray(0, pngSignature.length).equals(pngSignature) ||
    bytes.toString('base64') !== image.base64
  )
    return null;
  return { sha256: createHash('sha256').update(bytes).digest('hex'), byteSize: bytes.length };
}

function exactDigests(images: readonly SupportAiImage[]): readonly ExactImageDigest[] | null {
  if (images.length < 1 || images.length > SUPPORT_AI_VISION_MAX_IMAGES) return null;
  const digests: ExactImageDigest[] = [];
  const distinct = new Set<string>();
  let bytes = 0;
  for (const image of images) {
    const digest = normalizedImageDigest(image);
    if (digest === null || distinct.has(digest.sha256)) return null;
    bytes += digest.byteSize;
    if (bytes > SUPPORT_AI_VISION_MAX_TOTAL_BYTES) return null;
    distinct.add(digest.sha256);
    digests.push(digest);
  }
  return digests;
}

const grants = new WeakMap<
  object,
  {
    readonly attempt: PricedReviewAttempt;
    readonly step: SupportAiProviderStep;
    readonly digests: readonly ExactImageDigest[];
    readonly clock: Clock;
  }
>();

const grantBrand = Symbol('reviewed support image grant');

/** This object is meaningful only while registered by the governed dispatch authority. */
export type ReviewedImageGrant = { readonly [grantBrand]: true };

export class ReviewedSupportMediaAuthority {
  constructor(
    private readonly store: ReviewedImageDispatchStore,
    private readonly clock: Clock,
  ) {}

  async authorize(
    scope: TenantContext,
    input: Omit<ReviewedImageDispatch, 'sources'> & {
      readonly selections: readonly ReviewedImageSelection[];
    },
    tx: TransactionScope,
  ): Promise<ReviewedImageGrant | null> {
    const { selections, ...dispatch } = input;
    const now = this.clock.now();
    const digests = exactDigests(selections.map(({ image }) => image));
    const first = selections[0]?.source;
    if (
      digests === null ||
      first === undefined ||
      !isAdmittedReviewAttempt(dispatch.attempt) ||
      dispatch.attempt.tenantId !== scope.tenantId ||
      dispatch.attempt.provider !== dispatch.step.provider ||
      dispatch.attempt.model !== dispatch.step.model ||
      dispatch.attempt.leaseDeadlineMs <= now.getTime() ||
      new Set(selections.map(({ source }) => source.messageId)).size !== selections.length ||
      selections.some(
        ({ source }) =>
          source.channel !== first.channel ||
          source.threadId !== first.threadId ||
          source.customerId !== first.customerId ||
          source.botInstanceId !== first.botInstanceId ||
          source.controlEpoch !== first.controlEpoch,
      )
    )
      return null;
    const sources = selections.map(({ source }, index) => ({ ...source, ...digests[index]! }));
    if (!(await this.store.consumeReviewedImages(scope, { ...dispatch, sources }, now, tx)))
      return null;
    const grant = Object.freeze({ [grantBrand]: true as const });
    grants.set(grant, { ...dispatch, digests, clock: this.clock });
    return grant;
  }
}

/** Spend before comparing so a substitution attempt cannot try the same grant twice. */
export function takeReviewedImageGrant(
  grant: ReviewedImageGrant | undefined,
  step: SupportAiProviderStep,
  messages: readonly SupportAiMessage[],
  ready: boolean,
): boolean {
  if (grant === undefined) return false;
  const approval = grants.get(grant);
  grants.delete(grant);
  if (
    approval === undefined ||
    !ready ||
    approval.attempt.leaseDeadlineMs <= approval.clock.now().getTime() ||
    approval.step.provider !== step.provider ||
    approval.step.model !== step.model
  )
    return false;
  const digests = exactDigests(messages.flatMap(({ images }) => images ?? []));
  return (
    digests !== null &&
    digests.length === approval.digests.length &&
    digests.every(({ sha256, byteSize }, index) => {
      const expected = approval.digests[index]!;
      return expected.sha256 === sha256 && expected.byteSize === byteSize;
    }) &&
    beginReviewedProviderEgress(approval.attempt)
  );
}

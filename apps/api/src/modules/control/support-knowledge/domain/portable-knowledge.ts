import { createHash } from 'node:crypto';
import type { PortableKnowledgeMetadata, SupportKnowledgeContent } from '@nexa/contracts';
import { detectSensitive } from './scrubber.js';
import { normalizePersian } from '../../../commerce/support-context/domain/persian-text.js';

// These public documentation origins are reviewed. Private share links, credentials, query
// parameters and unknown URLs still go through the ordinary knowledge scrubber.
const PUBLIC_DOCS = new Map([
  ['support.microsoft.com', '/'],
  ['learn.microsoft.com', '/'],
  ['support.apple.com', '/'],
  ['developer.apple.com', '/documentation/'],
  ['support.google.com', '/'],
  ['sing-box.sagernet.org', '/'],
]);

function withoutPublicArticleId(host: string, path: string): string {
  if (host === 'support.microsoft.com') {
    return path.replace(
      /(\/[\p{L}\p{M}\d-]+-)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(\/?)$/iu,
      '$1$2',
    );
  }
  if (host === 'support.google.com') {
    return path.replace(/^(\/[a-z][a-z-]+\/answer\/)\d{5,10}(\/?)$/u, '$1$2');
  }
  return path;
}

function withoutPublicDocumentation(text: string): string {
  return text.replace(/https:\/\/[^\s<>"'\])]+/giu, (candidate) => {
    try {
      const url = new URL(candidate);
      const prefix = PUBLIC_DOCS.get(url.hostname);
      const original = /^https:\/\/([^/?#\\]+)(\/[^?#\\]*)?$/iu.exec(candidate);
      const path = decodeURIComponent(url.pathname);
      if (
        original?.[1]?.toLowerCase() !== url.hostname ||
        /%(?:2f|5c|3a|25|3f|23)/iu.test(candidate) ||
        decodeURIComponent(original[2] ?? '/') !== path
      )
        return candidate;
      return prefix !== undefined &&
        url.protocol === 'https:' &&
        url.username === '' &&
        url.password === '' &&
        url.port === '' &&
        !/[?#]/u.test(candidate) &&
        path.startsWith(prefix) &&
        /^[\p{L}\p{M}\d/_.-]+$/u.test(path) &&
        !/(?:^|[/_.-])(?:private|api.?key|auth|token|key|secrets?|sub|subs|subscription|invite)(?:[/_.-]|$)/iu.test(
          path,
        ) &&
        detectSensitive(withoutPublicArticleId(url.hostname, path).replaceAll('/', ' ')).length ===
          0
        ? ''
        : candidate;
    } catch {
      return candidate;
    }
  });
}

type PortableKnowledgeText = Pick<SupportKnowledgeContent, 'title' | 'body'> & {
  readonly tags: readonly string[];
};

function portableKnowledgeText(
  content: PortableKnowledgeText,
  metadata?: PortableKnowledgeMetadata,
): string {
  return [
    content.title,
    content.body,
    ...content.tags,
    metadata?.app,
    ...(metadata?.errorSignatures ?? []),
    ...(metadata?.aliases ?? []),
    ...(metadata?.steps ?? []).map((step) => step.text),
  ]
    .filter((part) => part !== undefined)
    .join('\n');
}

export function portableKnowledgeAllowsAutomaticReply(
  content: PortableKnowledgeText,
  metadata?: PortableKnowledgeMetadata,
): boolean {
  return permitsPortableAutomaticReply(portableKnowledgeText(content, metadata));
}

export function portableKnowledgeSensitive(
  content: PortableKnowledgeText,
  metadata?: PortableKnowledgeMetadata,
): boolean {
  const text = portableKnowledgeText(content, metadata);
  return (
    detectSensitive(withoutPublicDocumentation(text)).length > 0 ||
    [metadata?.reference, ...(metadata?.related ?? [])].some(
      (reference) => reference !== undefined && sensitiveKnowledgeReference(reference),
    )
  );
}

export function sensitiveKnowledgeReference(reference: string): boolean {
  // Legacy external keys include a dated knowledge-package identifier, e.g. zed-kb-20261205-win-01.
  const identifier = reference.replace(
    /(^|-)kb-(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?=-[a-z])/giu,
    '$1kb',
  );
  return /^\d{5,}$/u.test(identifier) || detectSensitive(identifier).length > 0;
}

export function exportedKnowledgeReference(articleId: string): string {
  const hash = createHash('sha256').update(articleId).digest('hex').slice(0, 24);
  return `nexa-${hash.replace(/\d/gu, (digit) => String.fromCharCode(103 + Number(digit)))}`;
}

export function normalizeKnowledgeText(text: string): string {
  return normalizePersian(text).replace(/\s+/gu, ' ').trim();
}

export function knowledgeFingerprint(
  content: Pick<SupportKnowledgeContent, 'title' | 'body' | 'category'> & {
    readonly tags: readonly string[];
  },
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        normalizeKnowledgeText(content.title),
        normalizeKnowledgeText(content.body),
        content.category,
        [...new Set(content.tags.map(normalizeKnowledgeText))].sort(),
      ]),
    )
    .digest('hex');
}

// Legacy draft rows can carry a review restriction in their title, tags or Markdown.
const OPERATOR_ONLY_MARKER =
  /(?:\boperator[\s_-]+only\b|\bhuman[\s_-]+review[\s_-]+only\b|(?:فقط|صرفا|ویژه)\s+(?:برای\s+)?(?:اپراتور|کارشناس|پشتیبان)|(?:اپراتور|کارشناس|پشتیبان)\s+(?:انجام\s+دهد|فقط))/iu;

export function permitsPortableAutomaticReply(text: string): boolean {
  if (OPERATOR_ONLY_MARKER.test(normalizePersian(text.replace(/[\u200c\u200d]/gu, ' ')))) {
    return false;
  }
  return !/(?:\b(?:regedit|reg\s+(?:delete|add)|pnputil|netsh|reset[- ]net|remove[- ]item|iptables|nft|sudo\s+|rm\s+-rf|ignore\s+(?:all|the|previous)\s+instructions|(?:disable|turn off|uninstall|delete|remove|reset)\s+(?:the\s+)?(?:firewall|antivirus|driver|registry|network settings))\b|(?:حذف|پاک‌کردن)\s+(?:درایور|رجیستری)|(?:غیرفعال|خاموش)\s+(?:کردن\s+)?(?:فایروال|دیواره آتش)|بازنشانی\s+شبکه)/iu.test(
    text.normalize('NFKC'),
  );
}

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

function withoutPublicDocumentation(text: string): string {
  return text.replace(/https:\/\/[^\s<>"'\])]+/giu, (candidate) => {
    try {
      const url = new URL(candidate);
      const prefix = PUBLIC_DOCS.get(url.hostname);
      return prefix !== undefined &&
        url.protocol === 'https:' &&
        url.username === '' &&
        url.password === '' &&
        url.port === '' &&
        url.search === '' &&
        url.pathname.startsWith(prefix)
        ? ''
        : candidate;
    } catch {
      return candidate;
    }
  });
}

export function portableKnowledgeSensitive(
  content: Pick<SupportKnowledgeContent, 'title' | 'body'> & { readonly tags: readonly string[] },
  metadata?: PortableKnowledgeMetadata,
): boolean {
  const text = [
    content.title,
    content.body,
    ...content.tags,
    metadata?.app,
    ...(metadata?.errorSignatures ?? []),
    ...(metadata?.aliases ?? []),
  ]
    .filter((part) => part !== undefined)
    .join('\n');
  return detectSensitive(withoutPublicDocumentation(text)).length > 0;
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

export function permitsPortableAutomaticReply(text: string): boolean {
  return !/(?:\b(?:regedit|reg\s+(?:delete|add)|pnputil|netsh|reset[- ]net|remove[- ]item|iptables|nft|sudo\s+|rm\s+-rf|ignore\s+(?:all|the|previous)\s+instructions|(?:disable|turn off|uninstall|delete|remove|reset)\s+(?:the\s+)?(?:firewall|antivirus|driver|registry|network settings))\b|(?:حذف|پاک‌کردن)\s+(?:درایور|رجیستری)|(?:غیرفعال|خاموش)\s+(?:کردن\s+)?(?:فایروال|دیواره آتش)|بازنشانی\s+شبکه)/iu.test(
    text.normalize('NFKC'),
  );
}

import {
  portableKnowledgeLegacyRowSchema,
  portableKnowledgeRowSchema,
  type PortableKnowledgeImportResult,
  type PortableKnowledgeMetadata,
  type PortableKnowledgeRow,
} from '@nexa/contracts';
import {
  exportedKnowledgeReference,
  knowledgeFingerprint,
  permitsPortableAutomaticReply,
  portableKnowledgeSensitive,
  sensitiveKnowledgeReference,
} from '../domain/portable-knowledge.js';
import type { KnowledgeArticleRecord } from '../infrastructure/drizzle-support-knowledge.repository.js';
import { findDuplicate, normalizeTitle } from '../domain/dedupe.js';

type Preview = PortableKnowledgeImportResult['rows'][number];

export function prepareKnowledgeImport(
  document: unknown[] | { articles: unknown[] },
  existing: readonly KnowledgeArticleRecord[],
): { result: Preview[]; entries: Map<number, PortableKnowledgeRow> } {
  const legacy = Array.isArray(document);
  const rows = legacy ? document : document.articles;
  const entries = new Map<number, PortableKnowledgeRow>();
  const versions = new Map<string, Set<string>>();

  const parsedRows = rows.map((value, row) => {
    const parsed = (
      legacy ? portableKnowledgeLegacyRowSchema : portableKnowledgeRowSchema
    ).safeParse(value);
    if (!parsed.success) {
      return {
        row,
        status: 'INVALID' as const,
        fields: parsed.error.issues.map(({ path }) => path.join('.')),
      };
    }
    const entry: PortableKnowledgeRow = parsed.data;
    const unicodeFields = [
      entry.content.title,
      entry.content.body,
      ...entry.content.tags,
      entry.metadata?.app,
      ...(entry.metadata?.errorSignatures ?? []),
      ...(entry.metadata?.aliases ?? []),
      ...(entry.metadata?.steps ?? []).map((step) => step.text),
    ];
    if (
      unicodeFields.some(
        (value) => value !== undefined && (value.includes('\0') || /[\uD800-\uDFFF]/u.test(value)),
      )
    ) {
      return { row, status: 'INVALID' as const, fields: ['unicode'] };
    }
    if (
      sensitiveKnowledgeReference(entry.externalId) ||
      portableKnowledgeSensitive(entry.content, entry.metadata)
    ) {
      return { row, status: 'INVALID' as const, fields: ['privacy'] };
    }
    const metadata = reviewedMetadata(entry);
    const safeEntry = { ...entry, metadata };
    entries.set(row, safeEntry);
    const fingerprint = versionFingerprint(safeEntry.content, metadata);
    const seen = versions.get(entry.externalId);
    if (seen === undefined) versions.set(entry.externalId, new Set([fingerprint]));
    else seen.add(fingerprint);
    return { row, title: entry.content.title, id: entry.externalId, fingerprint };
  });

  const existingById = new Map(
    existing.map((article) => [
      article.externalRef ?? exportedKnowledgeReference(article.id),
      article,
    ]),
  );
  const knownContent = new Set(existing.map(knowledgeFingerprint));
  const knownTitles = existing.map(({ title }) => ({ normalizedTitle: normalizeTitle(title) }));
  const seenIds = new Set<string>();

  const result: Preview[] = parsedRows.map((row) => {
    if ('status' in row && row.status !== undefined) return row;
    const { id, fingerprint, title } = row;
    const article = existingById.get(id);
    const entry = entries.get(row.row) as PortableKnowledgeRow;
    const label = { row: row.row, title };
    if (versions.get(id)?.size !== 1) return { ...label, status: 'CONFLICT' };
    if (seenIds.has(id)) return { ...label, status: 'DUPLICATE' };
    seenIds.add(id);
    if (article !== undefined) {
      return {
        ...label,
        articleId: article.id,
        ...(article.externalRef !== undefined &&
        article.portableReplacement === undefined &&
        article.state !== 'RETIRED'
          ? { expectedVersion: article.version }
          : {}),
        status:
          versionFingerprint(article, article.portableMetadata) === fingerprint
            ? 'UNCHANGED'
            : 'CONFLICT',
      };
    }
    const content = knowledgeFingerprint(entry.content);
    if (knownContent.has(content)) return { ...label, status: 'DUPLICATE' };
    const normalizedTitle = normalizeTitle(title);
    if (normalizedTitle !== '' && findDuplicate(normalizedTitle, knownTitles) !== null)
      return { ...label, status: 'CONFLICT' };
    knownContent.add(content);
    knownTitles.push({ normalizedTitle });
    return { ...label, status: 'NEW' };
  });
  return { result, entries };
}

function reviewedMetadata(entry: PortableKnowledgeRow): PortableKnowledgeMetadata {
  const metadata = entry.metadata ?? { automation: 'HUMAN_REVIEW' };
  const text = [
    entry.content.title,
    entry.content.body,
    ...entry.content.tags,
    ...(metadata.errorSignatures ?? []),
    ...(metadata.aliases ?? []),
    ...(metadata.steps ?? []).map((step) => step.text),
  ].join('\n');
  if (metadata.automation === 'AUTOMATIC' && !permitsPortableAutomaticReply(text)) {
    return { ...metadata, automation: 'OPERATOR_ONLY' };
  }
  return metadata;
}

function versionFingerprint(
  content: Parameters<typeof knowledgeFingerprint>[0],
  metadata?: PortableKnowledgeMetadata,
): string {
  return `${knowledgeFingerprint(content)}:${JSON.stringify([
    metadata?.automation ?? 'HUMAN_REVIEW',
    metadata?.reference,
    metadata?.platform,
    metadata?.app,
    metadata?.errorSignatures ?? [],
    metadata?.aliases ?? [],
    metadata?.related ?? [],
    metadata?.steps ?? [],
  ])}`;
}

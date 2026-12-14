import { classifyTicketReply, foldCustomerText } from '@nexa/contracts';

// This is the provenance stored in the existing Ticket classifier-rule column.
// A return stays actionable. The marker is evidence for reporting only.
export const SAME_ISSUE_RETURN_RULE = 'LEXICON_SAME_ISSUE_RETURN';

export function explicitlyReturnsToSameIssue(text: string | null): boolean {
  return (
    text !== null &&
    text.length <= 120 &&
    /^(?:(?:همون|همان|این) مشکل دوباره برگشت|مشکل قبلی دوباره پیش اومد|the same issue is back)[.!]?$/u.test(
      foldCustomerText(text).trim(),
    )
  );
}

export type NativeTicketReplyClassification = ReturnType<typeof classifyTicketReply> & {
  readonly rule?: typeof SAME_ISSUE_RETURN_RULE;
};

export function classifyNativeTicketReply(
  input: Parameters<typeof classifyTicketReply>[0],
): NativeTicketReplyClassification {
  const classification = classifyTicketReply(input);
  return !input.hasAttachment && explicitlyReturnsToSameIssue(input.text)
    ? { ...classification, rule: SAME_ISSUE_RETURN_RULE }
    : classification;
}

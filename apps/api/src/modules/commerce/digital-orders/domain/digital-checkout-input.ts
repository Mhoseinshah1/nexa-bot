import { COMMERCE_ERROR_CODES, errors, type DigitalFormField } from '@nexa/contracts';

export type CheckoutInput = string | number | boolean;

export function invalidOrder() {
  return errors.validation(
    COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
    'Invalid digital checkout input.',
  );
}

const isChoice = (field: DigitalFormField) =>
  field.kind === 'REGION' || field.kind === 'SINGLE_SELECT';

function valid(field: DigitalFormField, value: CheckoutInput, quantity: number): boolean {
  if (field.kind === 'ACKNOWLEDGMENT') return value === true;
  if (field.kind === 'QUANTITY') return value === quantity;
  if (field.kind === 'NUMBER')
    return typeof value === 'number' && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
  if (typeof value !== 'string' || value.trim() !== value || value.length === 0) return false;
  if (isChoice(field)) return field.options.some((option) => option.value === value);
  switch (field.kind) {
    case 'SHORT_TEXT':
      return value.length <= 120;
    case 'LONG_TEXT':
      return value.length <= 1000;
    case 'EMAIL':
      return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value);
    case 'TELEGRAM_USERNAME':
      return /^@?[A-Za-z0-9_]{5,32}$/u.test(value);
    case 'TELEGRAM_ID':
      return /^[1-9]\d{0,15}$/u.test(value);
    case 'GAME_PLAYER_ID': {
      const rule = field.playerId;
      if (rule === null || value.length < rule.min || value.length > rule.max) return false;
      switch (rule.characters) {
        case 'DIGITS':
          return /^\d+$/u.test(value);
        case 'ALPHANUMERIC':
          return /^[A-Za-z0-9]+$/u.test(value);
        case 'ALPHANUMERIC_DASH':
          return /^[A-Za-z0-9-]+$/u.test(value);
      }
      return false;
    }
    default:
      return false;
  }
}

export function classifyInputs(
  schema: readonly DigitalFormField[],
  submitted: Readonly<Record<string, CheckoutInput>>,
  quantity: number,
) {
  const keys = new Set(schema.map((field) => field.key));
  if (Object.keys(submitted).some((key) => !keys.has(key))) throw invalidOrder();

  const publicIdentifiers: Record<string, CheckoutInput> = Object.create(null) as Record<
    string,
    CheckoutInput
  >;
  const privateInputs: Record<string, CheckoutInput> = Object.create(null) as Record<
    string,
    CheckoutInput
  >;
  for (const field of schema) {
    const condition = field.requiresWhen;
    const relevant = condition === null || submitted[condition.key] === condition.equals;
    const supplied = Object.hasOwn(submitted, field.key);
    if (!relevant) {
      if (supplied) throw invalidOrder();
      continue;
    }
    const value = supplied ? submitted[field.key] : undefined;
    if (value === undefined) {
      if (field.required) throw invalidOrder();
      continue;
    }
    if (!valid(field, value, quantity)) throw invalidOrder();
    if (field.classification === 'PERSONAL') privateInputs[field.key] = value;
    else publicIdentifiers[field.key] = value;
  }
  return { publicIdentifiers, privateInputs };
}

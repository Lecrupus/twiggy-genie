/** Every expected failure in Twiggy is one of these, so REST and MCP can report it the same way. */
export type ErrorCode =
  | "UNAUTHENTICATED" | "NOT_FOUND" | "INVALID_INPUT" | "RATE_LIMITED" | "EMAIL_TAKEN" | "BAD_LOGIN"
  | "ALLERGEN" | "DIET" | "RESTAURANT_CLOSED" | "OUT_OF_AREA" | "DIFFERENT_RESTAURANT"
  | "CART_EMPTY" | "OVER_LIMIT" | "CONFIRMATION_INVALID" | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_USED" | "CART_CHANGED" | "NOT_CANCELLABLE";

const STATUS: Partial<Record<ErrorCode, number>> = {
  UNAUTHENTICATED: 401, BAD_LOGIN: 401, NOT_FOUND: 404, INVALID_INPUT: 400, RATE_LIMITED: 429,
};

export class TwiggyError extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly hint?: string) {
    super(message);
  }
  /** Business-rule refusals are 409 (the request was fine, the state or profile forbids it). */
  get status() {
    return STATUS[this.code] ?? 409;
  }
  toJSON() {
    return { error: { code: this.code, message: this.message, ...(this.hint && { hint: this.hint }) } };
  }
}

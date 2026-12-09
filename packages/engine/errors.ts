/** Why an operation did not do what it was asked. The code is stable; the message is English and translated by the interface. */
export type ErrorCode =
  | "invalid_input"
  | "not_found"
  | "conflict"
  | "refused"
  | "cancelled"
  | "unavailable"
  | "internal";

export class OperationError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

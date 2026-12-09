import type { ErrorCode } from "../protocol/wire.ts";

/** Why an operation did not do what it was asked: stated by the protocol (`packages/protocol/wire.ts`). */
export type { ErrorCode };

export class OperationError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

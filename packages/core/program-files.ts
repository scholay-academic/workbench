/**
 * Which files run something when they are opened. The rule lives in the protocol package
 * (`packages/protocol/open-check.ts`) so that the engine and every host apply the same one; core re-exports it.
 */
export * from "../protocol/open-check.ts";

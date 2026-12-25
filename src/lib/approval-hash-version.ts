/** Client-safe format metadata; hashing and verification live on the server in policy.ts. */
export const ARGUMENTS_HASH_VERSION = "v2";
export const ARGUMENTS_HASH_PATTERN = `^${ARGUMENTS_HASH_VERSION}:[0-9a-f]{64}$`;
export const ARGUMENTS_HASH_LENGTH = ARGUMENTS_HASH_VERSION.length + 1 + 64;
export const MODEL_ACTION_APPROVAL_TARGET = "model_action";
export const REAPPROVAL_REQUIRED = "REAPPROVAL_REQUIRED";
export const REAPPROVAL_MESSAGE = "This approval has an older or unverifiable argument binding. Ask the seat to raise a fresh request.";

const format = new RegExp(ARGUMENTS_HASH_PATTERN);
export function isCurrentArgumentsHash(value: unknown): value is string {
  return typeof value === "string" && value.length === ARGUMENTS_HASH_LENGTH && format.test(value);
}

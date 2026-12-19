import { z } from "zod";

/**
 * Boolean environment flag. `z.coerce.boolean()` must not be used for this:
 * it treats every non-empty string, including "false" and "0", as true.
 * Unset and blank values use the default; unrecognised values are rejected.
 */
export function envFlag(defaultValue: boolean) {
  return z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.stringbool().default(defaultValue)
  );
}

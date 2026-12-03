/**
 * Shared primitives for Crane business schemas (workflow / API error).
 *
 * Remote Protocol wire primitives (device ids, identity keys, tokens, epoch
 * timestamps) live in the vendored @dsh-remote/protocol package and are
 * re-exported from ./device.ts, ./auth.ts and ./control.ts.
 */
import { z } from "zod";

/** UUID v4-style (hyphenated, RFC 9562 variant, version 1-8). */
export const UuidSchema = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  "must be a hyphenated UUID (RFC 9562 variant, version 1-8)",
);

/** RFC 3339 timestamp string, used by Crane business schemas (workflow). */
export const TimestampSchema = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/,
    "must be an RFC 3339 timestamp",
  );

export type Uuid = z.infer<typeof UuidSchema>;
export type Timestamp = z.infer<typeof TimestampSchema>;

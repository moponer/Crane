/**
 * Standard API error schema (P0).
 *
 * Every error response from the Cloud API has this shape.
 */
import { z } from "zod";
import { UuidSchema } from "./primitives.js";

export const ApiErrorCodeSchema = z.enum([
  "bad_request",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "unprocessable",
  "rate_limited",
  "internal",
  "unavailable",
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ApiErrorSchema = z
  .object({
    ok: z.literal(false),
    /** Machine-readable error code. */
    code: ApiErrorCodeSchema,
    /** Human-readable message (English source, safe to show). */
    message: z.string().min(1).max(1024),
    /** Stable identifier for correlating with server logs. */
    traceId: UuidSchema,
    /** Optional machine-readable details, e.g. field validation failures. */
    details: z
      .array(
        z
          .object({
            /** Dotted path into the request payload, e.g. "device.name". */
            path: z.string().min(1).max(256),
            message: z.string().min(1).max(1024),
          })
          .strict(),
      )
      .max(64)
      .optional(),
  })
  .strict();

export type ApiError = z.infer<typeof ApiErrorSchema>;

/** Suggested HTTP status per error code (informational, enforced server-side). */
export const API_ERROR_STATUS: Readonly<Record<ApiErrorCode, number>> = Object.freeze({
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  unprocessable: 422,
  rate_limited: 429,
  internal: 500,
  unavailable: 503,
});

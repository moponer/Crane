/**
 * @crane/contracts — Crane Cloud shared contracts.
 *
 * - Remote Protocol v1 wire schemas/types: authoritative definitions live in
 *   the vendored @dsh-remote/protocol package; this package re-exports them
 *   (see ./device.ts, ./auth.ts, ./control.ts) and never redefines them.
 * - Crane business schemas (workflow, standard API error) are defined here.
 */
export * from "./primitives.js";
export * from "./device.js";
export * from "./auth.js";
export * from "./control.js";
export * from "./workflow.js";
export * from "./error.js";

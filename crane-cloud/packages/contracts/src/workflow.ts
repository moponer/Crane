/**
 * Workflow P0: WorkflowDefinition / WorkflowRun / StepRun.
 */
import { z } from "zod";
import { TimestampSchema, UuidSchema } from "./primitives.js";

/* ------------------------------------------------------------------ */
/* Triggers                                                            */
/* ------------------------------------------------------------------ */

export const ManualTriggerSchema = z
  .object({
    kind: z.literal("manual"),
  })
  .strict();

export const CronTriggerSchema = z
  .object({
    kind: z.literal("cron"),
    /** 5-field cron expression. */
    expression: z
      .string()
      .min(1)
      .max(128)
      .refine((s) => s.trim().split(/\s+/).length === 5, "cron expression must have 5 fields"),
    /** IANA time zone for evaluation, e.g. "Asia/Shanghai". */
    timezone: z.string().min(1).max(64),
  })
  .strict();

export const EventTriggerSchema = z
  .object({
    kind: z.literal("event"),
    /** Event name to subscribe to, e.g. "device.offline". */
    eventName: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[a-z][a-z0-9._-]*$/, "eventName must be a lowercase dotted token"),
  })
  .strict();

export const TriggerSchema = z.union([ManualTriggerSchema, CronTriggerSchema, EventTriggerSchema]);
export type Trigger = z.infer<typeof TriggerSchema>;

/* ------------------------------------------------------------------ */
/* Node kinds                                                          */
/* ------------------------------------------------------------------ */

/** agent — run an agent task. */
export const AgentNodeSchema = z
  .object({
    kind: z.literal("agent"),
    id: z.string().min(1).max(128),
    /** Free-form prompt / instruction template. */
    prompt: z.string().min(1).max(65536),
    /** Device that executes the agent node. */
    deviceId: UuidSchema.optional(),
    /** Soft timeout in seconds. */
    timeoutSeconds: z.number().int().positive().max(86400).optional(),
  })
  .strict();

/** approval — pause the run until a human decides. */
export const ApprovalNodeSchema = z
  .object({
    kind: z.literal("approval"),
    id: z.string().min(1).max(128),
    /** What the approver is asked. */
    question: z.string().min(1).max(4096),
    /** Expire the approval after this many seconds; treated as rejection. */
    timeoutSeconds: z.number().int().positive().max(2592000).optional(),
  })
  .strict();

/** condition — branch on a simple expression. */
export const ConditionNodeSchema = z
  .object({
    kind: z.literal("condition"),
    id: z.string().min(1).max(128),
    /**
     * P0 expression: restricted expression language over run context,
     * e.g. "steps.build.status == 'success'". Syntax is validated by the
     * engine, not by this schema beyond shape.
     */
    expression: z.string().min(1).max(4096),
    /** Branch: id -> node id to jump to. */
    branches: z
      .array(
        z
          .object({
            when: z.string().min(1).max(128),
            goto: z.string().min(1).max(128),
          })
          .strict(),
      )
      .max(32),
    /** Node id when no branch matches; run fails if omitted and nothing matches. */
    fallback: z.string().min(1).max(128).optional(),
  })
  .strict();

export const WorkflowNodeSchema = z.union([AgentNodeSchema, ApprovalNodeSchema, ConditionNodeSchema]);
export type WorkflowNode = z.infer<typeof WorkflowNodeSchema>;
export type AgentNode = z.infer<typeof AgentNodeSchema>;
export type ApprovalNode = z.infer<typeof ApprovalNodeSchema>;
export type ConditionNode = z.infer<typeof ConditionNodeSchema>;

/* ------------------------------------------------------------------ */
/* on_offline policy                                                   */
/* ------------------------------------------------------------------ */

/** Behaviour when the target device is offline when the node is due. */
export const OnOfflinePolicySchema = z.enum(["skip", "run_once", "expire"]);
export type OnOfflinePolicy = z.infer<typeof OnOfflinePolicySchema>;

/* ------------------------------------------------------------------ */
/* concurrency policy                                                  */
/* ------------------------------------------------------------------ */

/** Behaviour when a run is triggered while another instance is active. */
export const ConcurrencyPolicySchema = z.enum(["forbid", "queue", "replace"]);
export type ConcurrencyPolicy = z.infer<typeof ConcurrencyPolicySchema>;

/* ------------------------------------------------------------------ */
/* WorkflowDefinition                                                  */
/* ------------------------------------------------------------------ */

export const WorkflowDefinitionSchema = z
  .object({
    workflowId: UuidSchema,
    name: z.string().min(1).max(128),
    /** Definition revision, monotonically increasing per workflowId. */
    revision: z.number().int().nonnegative(),
    triggers: z.array(TriggerSchema).min(1).max(16),
    nodes: z.array(WorkflowNodeSchema).min(1).max(256),
    /** Entry node id; must exist in nodes (checked by refine below). */
    entry: z.string().min(1).max(128),
    onOffline: OnOfflinePolicySchema,
    concurrency: ConcurrencyPolicySchema,
    enabled: z.boolean(),
  })
  .strict()
  .refine(
    (w) => {
      const ids = new Set(w.nodes.map((n) => n.id));
      if (!ids.has(w.entry)) return false;
      const targets = [
        w.entry,
        ...(w.nodes.some((n) => n.kind === "condition") ? w.nodes.filter((n) => n.kind === "condition").flatMap((n) => [n.fallback ?? "", ...n.branches.map((b) => b.goto)]) : []),
      ];
      return targets.every((t) => t === "" || ids.has(t));
    },
    "entry and condition targets must reference existing node ids",
  );

export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;

/* ------------------------------------------------------------------ */
/* Run / StepRun                                                       */
/* ------------------------------------------------------------------ */

export const RunStatusSchema = z.enum([
  "pending",
  "running",
  "awaiting_approval",
  "succeeded",
  "failed",
  "skipped",
  "cancelled",
  "expired",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const StepStatusSchema = z.enum([
  "pending",
  "running",
  "awaiting_approval",
  "succeeded",
  "failed",
  "skipped",
  "cancelled",
  "expired",
]);
export type StepStatus = z.infer<typeof StepStatusSchema>;

/** One node execution within a run. */
export const StepRunSchema = z
  .object({
    stepId: UuidSchema,
    nodeId: z.string().min(1).max(128),
    nodeKind: z.enum(["agent", "approval", "condition"]),
    status: StepStatusSchema,
    startedAt: TimestampSchema.optional(),
    finishedAt: TimestampSchema.optional(),
    /** Agent output / approval decision / condition evaluation result. */
    result: z.string().max(65536).optional(),
    error: z.string().max(4096).optional(),
    /** Who approved (device or user id) for approval nodes. */
    approvedBy: z.string().min(1).max(128).optional(),
  })
  .strict()
  .refine(
    (s) =>
      !(
        (s.status === "succeeded" || s.status === "failed" || s.status === "skipped" || s.status === "cancelled" || s.status === "expired") &&
        s.finishedAt === undefined
      ),
    "finishedAt is required for terminal step statuses",
  );

export type StepRun = z.infer<typeof StepRunSchema>;

/** A workflow run instance. */
export const WorkflowRunSchema = z
  .object({
    runId: UuidSchema,
    workflowId: UuidSchema,
    revision: z.number().int().nonnegative(),
    status: RunStatusSchema,
    /** What triggered this run. */
    trigger: TriggerSchema,
    startedAt: TimestampSchema,
    finishedAt: TimestampSchema.optional(),
    steps: z.array(StepRunSchema).max(256),
    error: z.string().max(4096).optional(),
  })
  .strict()
  .refine(
    (r) =>
      !(
        (r.status === "succeeded" || r.status === "failed" || r.status === "skipped" || r.status === "cancelled" || r.status === "expired") &&
        r.finishedAt === undefined
      ),
    "finishedAt is required for terminal run statuses",
  );

export type WorkflowRun = z.infer<typeof WorkflowRunSchema>;

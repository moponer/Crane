import { describe, expect, it } from "vitest";
import {
  ApiErrorSchema,
  WorkflowDefinitionSchema,
  WorkflowRunSchema,
  type WorkflowDefinition,
} from "../src/index.js";
import { VALID_UUID } from "./primitives.test.js";

const agentNode = {
  kind: "agent" as const,
  id: "build",
  prompt: "do the thing",
  deviceId: VALID_UUID,
};

function workflow(): WorkflowDefinition {
  return {
    workflowId: VALID_UUID,
    name: "nightly",
    revision: 1,
    triggers: [{ kind: "cron", expression: "0 2 * * *", timezone: "Asia/Shanghai" }],
    nodes: [agentNode],
    entry: "build",
    onOffline: "run_once",
    concurrency: "queue",
    enabled: true,
  };
}

describe("WorkflowDefinitionSchema", () => {
  it("accepts manual / cron / event triggers and all node kinds", () => {
    expect(WorkflowDefinitionSchema.safeParse(workflow()).success).toBe(true);

    const approval = {
      workflowId: VALID_UUID,
      name: "w2",
      revision: 0,
      triggers: [{ kind: "manual" }],
      nodes: [
        { kind: "approval", id: "ask", question: "proceed?" },
        agentNode,
      ],
      entry: "ask",
      onOffline: "skip" as const,
      concurrency: "forbid" as const,
      enabled: false,
    };
    expect(WorkflowDefinitionSchema.safeParse(approval).success).toBe(true);

    const condition = {
      ...workflow(),
      triggers: [{ kind: "event", eventName: "device.offline" }],
      nodes: [
        { kind: "condition", id: "check", expression: "steps.build.status == 'success'", branches: [{ when: "ok", goto: "build" }] },
        agentNode,
      ],
      entry: "check",
    };
    expect(WorkflowDefinitionSchema.safeParse(condition).success).toBe(true);
  });

  it("rejects invalid trigger kinds and malformed cron", () => {
    expect(
      WorkflowDefinitionSchema.safeParse({
        ...workflow(),
        triggers: [{ kind: "webhook" }],
      }).success,
    ).toBe(false);
    expect(
      WorkflowDefinitionSchema.safeParse({
        ...workflow(),
        triggers: [{ kind: "cron", expression: "* * *", timezone: "UTC" }],
      }).success,
    ).toBe(false);
    expect(
      WorkflowDefinitionSchema.safeParse({
        ...workflow(),
        triggers: [{ kind: "event", eventName: "BAD EVENT" }],
      }).success,
    ).toBe(false);
  });

  it("rejects dangling entry / condition targets and unknown onOffline/concurrency", () => {
    expect(WorkflowDefinitionSchema.safeParse({ ...workflow(), entry: "ghost" }).success).toBe(
      false,
    );
    expect(
      WorkflowDefinitionSchema.safeParse({
        ...workflow(),
        nodes: [
          { kind: "condition", id: "c", expression: "true", branches: [{ when: "a", goto: "ghost" }] },
          agentNode,
        ],
        entry: "c",
      }).success,
    ).toBe(false);
    expect(
      WorkflowDefinitionSchema.safeParse({ ...workflow(), onOffline: "retry_forever" }).success,
    ).toBe(false);
    expect(
      WorkflowDefinitionSchema.safeParse({ ...workflow(), concurrency: "merge" }).success,
    ).toBe(false);
    expect(
      WorkflowDefinitionSchema.safeParse({ ...workflow(), triggers: [] }).success,
    ).toBe(false);
    expect(
      WorkflowDefinitionSchema.safeParse({ ...workflow(), nodes: [] }).success,
    ).toBe(false);
  });
});

describe("WorkflowRunSchema", () => {
  const step = {
    stepId: VALID_UUID,
    nodeId: "build",
    nodeKind: "agent" as const,
    status: "succeeded" as const,
    startedAt: "2026-01-01T00:00:00Z",
    finishedAt: "2026-01-01T00:01:00Z",
    result: "ok",
  };
  const run = {
    runId: VALID_UUID,
    workflowId: VALID_UUID,
    revision: 1,
    status: "succeeded" as const,
    trigger: { kind: "manual" },
    startedAt: "2026-01-01T00:00:00Z",
    finishedAt: "2026-01-01T00:01:00Z",
    steps: [step],
  };

  it("accepts a valid run", () => {
    expect(WorkflowRunSchema.safeParse(run).success).toBe(true);
  });

  it("requires finishedAt on terminal statuses", () => {
    expect(WorkflowRunSchema.safeParse({ ...run, finishedAt: undefined }).success).toBe(false);
    expect(
      WorkflowRunSchema.safeParse({ ...run, status: "running", finishedAt: undefined }).success,
    ).toBe(true);
  });

  it("requires finishedAt on terminal step statuses", () => {
    expect(
      WorkflowRunSchema.safeParse({
        ...run,
        steps: [{ ...step, finishedAt: undefined }],
      }).success,
    ).toBe(false);
    expect(
      WorkflowRunSchema.safeParse({
        ...run,
        status: "running" as const,
        finishedAt: undefined,
        steps: [{ ...step, finishedAt: undefined, status: "running" as const }],
      }).success,
    ).toBe(true);
  });
});

describe("ApiErrorSchema", () => {
  it("accepts a standard error", () => {
    expect(
      ApiErrorSchema.safeParse({
        ok: false,
        code: "unauthorized",
        message: "token expired",
        traceId: VALID_UUID,
      }).success,
    ).toBe(true);
    expect(
      ApiErrorSchema.safeParse({
        ok: false,
        code: "unprocessable",
        message: "validation failed",
        traceId: VALID_UUID,
        details: [{ path: "device.name", message: "required" }],
      }).success,
    ).toBe(true);
  });

  it("rejects unknown codes and wrong ok", () => {
    expect(
      ApiErrorSchema.safeParse({
        ok: false,
        code: "who_knows",
        message: "x",
        traceId: VALID_UUID,
      }).success,
    ).toBe(false);
    expect(
      ApiErrorSchema.safeParse({ ok: true, code: "internal", message: "x", traceId: VALID_UUID })
        .success,
    ).toBe(false);
    expect(
      ApiErrorSchema.safeParse({ ok: false, code: "internal", message: "", traceId: VALID_UUID })
        .success,
    ).toBe(false);
  });
});

import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1'
import type { WorkflowDefinition } from '@crane/contracts'

export type StepInput = {
  runId: string
  workflowId: string
  revision: number
  nodeId: string
  prompt: string
  deviceId?: string
}

export type StepOutput = {
  status: 'success'
  result: string
}

export type RunInput = {
  definition: WorkflowDefinition
}

/** The Remote ACP adapter is supplied by the device integration package. */
export interface RemoteStepTransport {
  dispatch(input: StepInput, idempotencyKey: string): Promise<StepOutput>
}

export function createCraneWorkflows(transport: RemoteStepTransport) {
  const hatchet = HatchetClient.init()
  const agentStep = hatchet.task<StepInput, StepOutput>({
    name: 'crane.agent-step.v1',
    fn: async input => transport.dispatch(input, `${input.runId}:${input.nodeId}`),
  })
  const workflow = hatchet.durableTask<RunInput, { status: 'succeeded'; result: string }>({
    name: 'crane.workflow.v1',
    fn: async (input, ctx) => {
      const byId = new Map(input.definition.nodes.map(node => [node.id, node]))
      const outputs = new Map<string, StepOutput>()
      const runId = ctx.workflowRunId()
      let currentId: string | undefined = input.definition.entry
      let result = ''
      let transitions = 0
      while (currentId) {
        if (++transitions > input.definition.nodes.length + 1) throw new Error('WORKFLOW_CYCLE_DETECTED')
        const node = byId.get(currentId)
        if (!node) throw new Error('WORKFLOW_NODE_NOT_FOUND')
        if (node.kind === 'agent') {
          const output = await ctx.spawnChild(agentStep, {
            runId: runId,
            workflowId: input.definition.workflowId,
            revision: input.definition.revision,
            nodeId: node.id,
            prompt: node.prompt,
            ...(node.deviceId ? { deviceId: node.deviceId } : {}),
          }, { key: `${runId}:${node.id}` })
          outputs.set(node.id, output)
          result = output.result
        } else if (node.kind === 'approval') {
          const answer = await ctx.waitForEvent(`crane.approval.${runId}.${node.id}`)
          if (answer.approved !== true) throw new Error('WORKFLOW_APPROVAL_REJECTED')
          result = 'approved'
        } else {
          const branch = evaluateCondition(node.expression, outputs)
          currentId = node.branches.find(candidate => candidate.when === branch)?.goto ?? node.fallback
          if (!currentId) throw new Error('WORKFLOW_CONDITION_UNMATCHED')
          continue
        }
        const currentIndex = input.definition.nodes.findIndex(candidate => candidate.id === currentId)
        currentId = input.definition.nodes[currentIndex + 1]?.id
      }
      return { status: 'succeeded', result }
    },
  })
  return { hatchet, workflow, agentStep }
}

/** P0 deliberately supports only comparisons against prior Agent node outputs. */
export function evaluateCondition(expression: string, outputs: ReadonlyMap<string, StepOutput>): string {
  const match = /^steps\.([A-Za-z0-9_-]+)\.(status|result)\s*(==|!=)\s*'([^']*)'$/.exec(expression)
  if (!match) throw new Error('WORKFLOW_CONDITION_UNSUPPORTED')
  const [, nodeId, field, operator, expected] = match
  const actual = outputs.get(nodeId!)?.[field as 'status' | 'result']
  if (actual === undefined) throw new Error('WORKFLOW_CONDITION_INPUT_MISSING')
  return (operator === '==' ? actual === expected : actual !== expected) ? 'true' : 'false'
}

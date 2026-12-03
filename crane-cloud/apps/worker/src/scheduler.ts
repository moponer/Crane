import type { WorkflowDefinition } from '@crane/contracts'
import type { createCraneWorkflows } from './workflow.js'

type Workflows = ReturnType<typeof createCraneWorkflows>

export async function registerWorkflowCron(workflows: Workflows, definition: WorkflowDefinition, expression: string) {
  if (!definition.enabled) throw new Error('WORKFLOW_DISABLED')
  return workflows.hatchet.cron.create(workflows.workflow, {
    name: `${definition.workflowId}:revision-${definition.revision}`,
    expression,
    input: { definition },
    additionalMetadata: {
      accountWorkflowId: definition.workflowId,
      revision: String(definition.revision),
    },
  })
}

export async function runWorkflowManually(workflows: Workflows, definition: WorkflowDefinition) {
  return workflows.workflow.run({ definition })
}

import { describe, expect, it } from 'vitest'
import { evaluateCondition, type StepOutput } from './workflow.js'

describe('workflow condition P0', () => {
  const outputs = new Map<string, StepOutput>([['build', { status: 'success', result: 'done' }]])
  it('compares only declared prior outputs', () => {
    expect(evaluateCondition("steps.build.status == 'success'", outputs)).toBe('true')
    expect(evaluateCondition("steps.build.result != 'failed'", outputs)).toBe('true')
  })
  it('rejects arbitrary expressions and missing outputs', () => {
    expect(() => evaluateCondition('process.exit(1)', outputs)).toThrow('WORKFLOW_CONDITION_UNSUPPORTED')
    expect(() => evaluateCondition("steps.unknown.status == 'success'", outputs)).toThrow('WORKFLOW_CONDITION_INPUT_MISSING')
  })
})

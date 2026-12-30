import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
export { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'

export function assertUsableApiKey(raw: string, pkg: string, ref: string): string {
  const checked = normalizeApiKey(raw)
  if (checked.ok) return checked.value
  const problem = checked.reason === 'empty' ? 'is blank' : 'contains characters no HTTP header can carry'
  throw new LlmError(`${pkg}: the API key resolved from ${ref} ${problem}; set ${ref} to the raw key`, 'INVALID_CREDENTIAL')
}

type Admission = (agent: Agent, selection: Readonly<ModelSelection>) => boolean

interface FileToolRegistry {
  include(source: {
    get(name: string, scope?: object): ToolDefinition | undefined
    getAll(scope?: object): readonly ToolDefinition[]
  }): void
}

/** Re-evaluate tool visibility for each model selection on both registry roots. */
export function registerFileTool(tools: FileToolRegistry, tool: ToolDefinition, admitted: Admission): void {
  const visible = (scope?: object) => {
    if (scope === undefined) return true // unscoped catalog
    if (!('session' in scope && 'model' in scope)) return false // preset, not an Agent
    const agent = scope as Agent
    const selection = agent.model.current()
    return selection !== undefined && admitted(agent, selection)
  }
  tools.include({
    get: (name, scope) => name === tool.name && visible(scope) ? tool : undefined,
    getAll: scope => visible(scope) ? [tool] : [],
  })
}

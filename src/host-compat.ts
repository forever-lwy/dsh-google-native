import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import * as credentials from '@deepseek-ai/dsh-credentials'
import * as llm from '@deepseek-ai/dsh-llm'
import * as session from '@deepseek-ai/dsh-session'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

// DSH 0.3 moved the key predicate to credentials and leaves diagnostics to
// each provider. Never put the supplied key in a failure or a log.
const keyHost = 'normalizeApiKey' in credentials ? credentials : llm
const { normalizeApiKey } = keyHost as {
  normalizeApiKey(raw: string): { ok: true; value: string } | { ok: false; reason: 'empty' | 'illegalCharacters' }
}

export function assertUsableApiKey(raw: string, pkg: string, ref: string): string {
  const checked = normalizeApiKey(raw)
  if (checked.ok) return checked.value
  const problem = checked.reason === 'empty' ? 'is blank' : 'contains characters no HTTP header can carry'
  throw new llm.LlmError(`${pkg}: the API key resolved from ${ref} ${problem}; set ${ref} to the raw key`, 'INVALID_CREDENTIAL')
}

// Use the host's writer so records retain their validation, sequencing,
// ignorable flag and rollback behavior. Only 0.3 ships the separate store.
interface RecordApi {
  appendPluginRecord<K extends keyof session.PluginRecordMap>(
    target: session.Session, type: K, data: session.PluginRecordMap[K],
  ): session.SessionSeq
  pluginRecordOf(event: session.SessionEvent): session.PluginRecord | undefined
}
const storePackage = '@deepseek-ai/dsh-session-store'
export const { appendPluginRecord, pluginRecordOf }: RecordApi =
  'appendPluginRecord' in session ? session : await import(storePackage)

type Admission = (agent: Agent, selection: Readonly<ModelSelection>) => boolean

interface FileToolRegistry {
  register(tool: ToolDefinition, options: {
    when(input: { agent: Agent; modelSelection: Readonly<ModelSelection> }): boolean
  }): void
  include?(source: {
    get(name: string, scope?: object): ToolDefinition | undefined
    getAll(scope?: object): readonly ToolDefinition[]
  }): void
}

/** 0.2 captures the activation condition with the step. In 0.3 a registry
 * serves both native and PTC roots. Check the current selection on each read
 * so model switches and either provider's shared file preference take effect. */
export function registerFileTool(tools: FileToolRegistry, tool: ToolDefinition, admitted: Admission): void {
  if (!tools.include) {
    tools.register(tool, { when: ({ agent, modelSelection }) => admitted(agent, modelSelection) })
    return
  }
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

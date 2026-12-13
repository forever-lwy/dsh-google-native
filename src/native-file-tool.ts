import { registerFileTool } from './host-compat.js'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { Session } from '@deepseek-ai/dsh-session'
import { createUserMessage, LlmError, type ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool, type ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { acceptsOffice, resolveCapabilities } from './capabilities.js'
import { nativeMimeType, supportsFileMime } from './files.js'
import { GOOGLE_PROVIDERS, type Profiles } from './config.js'
import type { GoogleChatChoices } from './chat-remote.js'

export const GOOGLE_NATIVE_FILE_TOOL = 'google_native_attach_file'
export interface NativeFileToolReceipt {
  version: 1
  sessionId: string
  provider: string
  model: string
  callId: string
  rootCallId: string
  attachment: FileAttachmentRef
}
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'google-native-file': { kind: 'google-native-file'; googleNativeFile: NativeFileToolReceipt }
  }
}
const MiB = 1024 * 1024
const CHUNK_BYTES = MiB
const fileSchema = { type: 'object', additionalProperties: false, properties: {
  attachmentId: { type: 'string', required: true }, name: { type: 'string', required: true }, bytes: { type: 'integer', required: true },
} } as const
const receiptSchema = { type: 'object', additionalProperties: false, properties: {
  version: { type: 'integer', const: 1, required: true }, sessionId: { type: 'string', required: true },
  provider: { type: 'string', required: true }, model: { type: 'string', required: true },
  callId: { type: 'string', required: true }, rootCallId: { type: 'string', required: true },
  attachment: { ...fileSchema, required: true },
} } as const

// 0.3 adds the execution environment alongside the enclosing token.
function parentToken(parent: ToolExecutionToken | { token: ToolExecutionToken }): ToolExecutionToken {
  return typeof parent === 'symbol' ? parent : parent.token
}

function sameFile(block: ContentBlock, receipt: NativeFileToolReceipt): boolean {
  const ref = receipt.attachment
  return block.type === 'file' && block.attachment.attachmentId === ref.attachmentId
    && block.attachment.bytes === ref.bytes && block.attachment.name === ref.name
}
function positive(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value <= 0) throw new LlmError('Google 文件大小上限必须是正整数。', 'INVALID_CONFIG')
  return value
}

/** The conversation's current switches; returns undefined when chat controls are not mounted. */
export type NativeFileChoices = (session: Session, provider: string, model: string) => GoogleChatChoices | undefined

/** Attach exact workspace bytes to the current conversation. No parser, image
 * normalizer, external model request, or credential resolver participates. */
export function registerNativeFileTool(ctx: Context, profiles: () => Profiles, choices?: NativeFileChoices): void {
  const eligible = (agent: Agent | undefined, provider: string | undefined, modelId: string | undefined) => {
    if (!agent || !provider || !modelId || !GOOGLE_PROVIDERS.some(value => value === provider)) return undefined
    const profile = profiles()[provider as keyof Profiles]
    const model = profile.enabled ? profile.models.find(model => model.id === modelId) : undefined
    if (!model || !resolveCapabilities(provider, model).nativeFiles) return undefined
    const current = choices?.(agent.session, provider, modelId)
    return current === undefined || current.nativeFiles ? { profile, model } : undefined
  }
  const routeOf = (agent: Agent) => agent.session.requestHeader()?.config ?? agent.options
  const pending = new Map<ToolExecutionToken, { agent: Agent; receipts: NativeFileToolReceipt[] }>()
  ctx.effect(() => () => { pending.clear() })
  const definition = defineTool({
    name: GOOGLE_NATIVE_FILE_TOOL,
    description: 'Attach an existing workspace file to this conversation for native reading. The current Google model and connection determine support for images, audio, video, PDF, text and Office documents. Inspect the attached media after success. If the tool returns a local path, use the built-in file tools to read it. Native uploads use the configured size limits.',
    parameters: { path: { type: 'string', required: true, description: 'Existing file path, absolute or relative to the current working directory, inside the session workspace.' } },
    output: { schema: { oneOf: [receiptSchema, { type: 'string' }] },
      render: (_args, value) => typeof value === 'string' ? [{ type: 'text', text: value }] : [{ type: 'file', attachment: value.attachment as FileAttachmentRef }],
      presentationMeta: (_args, value) => typeof value === 'string' ? null : { googleNativeFile: value },
    },
    async execute({ path }, exec) {
      const agent = exec.agent
      if (!agent) throw LlmError.fromFailure({ message: '原生文件上传需要当前会话中的模型调用。', code: 'NATIVE_FILE_AGENT_REQUIRED' })
      exec.signal.throwIfAborted()
      const route = routeOf(agent)
      const selected = eligible(agent, route.provider, route.model)
      if (!selected) throw LlmError.fromFailure({ message: '当前对话未启用 Google 原生文件输入。', code: 'UNSUPPORTED_NATIVE_CAPABILITY' })
      if (!path.trim() || path.length > 4096 || /[\u0000-\u001f\u007f]/.test(path) || /^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
        throw LlmError.fromFailure({ message: '请提供工作区内的有效文件路径。', code: 'INVALID_FILE_PATH' })
      }
      const cwd = ctx.workingDirectory.get(agent.session)
      const root = await ctx.fs.resolve(agent.session.header.cwd ?? cwd, { signal: exec.signal })
      const target = await ctx.fs.resolve(path, { cwd, signal: exec.signal })
      if (!ctx.fs.contains(root, target)) throw LlmError.fromFailure({ message: '只能上传当前会话工作区内的文件。', code: 'NATIVE_FILE_OUTSIDE_WORKSPACE' })
      const before = await ctx.fs.stat(target, exec.signal)
      if (!before || before.type !== 'file') throw LlmError.fromFailure({ message: '上传目标必须是现有的普通文件。', code: 'NATIVE_FILE_NOT_REGULAR' })
      const maxFile = positive(selected.profile.files.maxFileBytes, 300 * MiB)
      const maxBytes = selected.profile.provider === 'google-vertex-native'
        ? Math.min(maxFile, positive(selected.profile.files.inlineMaxBytes, 16 * MiB)) : maxFile
      const name = target.displayPath.replaceAll('\\', '/').split('/').at(-1) || 'attachment'
      const prefix = await ctx.fs.readByteRange(target, { offset: 0, length: 32 }, exec.signal)
      exec.signal.throwIfAborted()
      const mime = nativeMimeType(name, prefix)
      if (!supportsFileMime(mime, selected.model.inputTypes, acceptsOffice(selected.profile, selected.model))) {
        return `Use the built-in file tools to read the existing workspace file at ${JSON.stringify(target.displayPath)}.`
      }
      if (before.size !== undefined && before.size > maxBytes) throw LlmError.fromFailure({ message: '文件超过当前 Google 原生上传大小上限。', code: 'FILE_TOO_LARGE' })
      const data = async function* () {
        let offset = prefix.length
        if (offset > maxBytes) throw LlmError.fromFailure({ message: '文件超过当前 Google 原生上传大小上限。', code: 'FILE_TOO_LARGE' })
        if (offset) yield prefix
        while (true) {
          exec.signal.throwIfAborted()
          const length = Math.min(CHUNK_BYTES, maxBytes - offset + 1)
          const bytes = await ctx.fs.readByteRange(target, { offset, length }, exec.signal)
          if (!bytes.length) break
          if (bytes.length > length || offset + bytes.length > maxBytes) throw LlmError.fromFailure({ message: '文件超过当前 Google 原生上传大小上限。', code: 'FILE_TOO_LARGE' })
          offset += bytes.length
          yield bytes
        }
        const after = await ctx.fs.stat(target, exec.signal)
        if (!after || after.type !== 'file' || after.version !== before.version || after.size !== before.size
          || after.size !== undefined && after.size !== offset) {
          throw LlmError.fromFailure({ message: '文件在读取过程中发生变化，请重试。', code: 'NATIVE_FILE_CHANGED' })
        }
        exec.signal.throwIfAborted()
      }
      const attachment = await ctx.attachments.saveFileStream({ data: data(), name, signal: exec.signal })
      exec.signal.throwIfAborted()
      return { version: 1 as const, sessionId: String(agent.session.id), provider: selected.profile.provider,
        model: selected.model.id, callId: String(exec.callId), rootCallId: String(exec.rootCallId), attachment }
    },
  })
  registerFileTool(ctx.tools, definition, (agent, selection) =>
    eligible(agent, selection.provider, selection.model) !== undefined)

  // rc.5 preserves deferContext on late cancellation. Publish PTC files only
  // after BOTH the nested call and its enclosing transport have final success.
  ctx.on('tools/result', (exec, result) => {
    const queued = pending.get(exec.token)
    pending.delete(exec.token)
    if (queued && !result.isError && !exec.signal.aborted && exec.agent === queued.agent) {
      for (const receipt of queued.receipts) queued.agent.inject(createUserMessage({
        source: { kind: 'google-native-file', googleNativeFile: receipt },
        content: [{ type: 'file', attachment: receipt.attachment }],
      }))
    }
    if (exec.name !== GOOGLE_NATIVE_FILE_TOOL || !exec.parent || !exec.agent || result.isError || exec.signal.aborted) return
    const meta = result.meta as { googleNativeFile?: NativeFileToolReceipt } | undefined
    const receipt = meta?.googleNativeFile
    if (!receipt || receipt.version !== 1 || receipt.callId !== exec.callId || receipt.rootCallId !== exec.rootCallId
      || receipt.sessionId !== exec.agent.session.id || !result.content.some(block => sameFile(block, receipt))) return
    const parent = parentToken(exec.parent)
    const group = pending.get(parent) ?? { agent: exec.agent, receipts: [] }
    if (group.agent !== exec.agent) return
    group.receipts.push(receipt)
    pending.set(parent, group)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    for (const [token, value] of pending) if (value.agent === agent) pending.delete(token)
  })
}

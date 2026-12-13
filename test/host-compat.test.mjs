import assert from 'node:assert/strict'
import test from 'node:test'
import { assertUsableApiKey } from '../lib/host-compat.js'
import { registerNativeFileTool, GOOGLE_NATIVE_FILE_TOOL as name } from '../lib/native-file-tool.js'
import { defaultProfile } from '../lib/config.js'

test('key validation trims padding and never includes invalid secrets in errors', () => {
  const check = value => assertUsableApiKey(value, 'test-provider', 'TEST_API_KEY')
  assert.equal(check(' \tvalue-123\n'), 'value-123')
  for (const input of ['  ', 'private value', 'private\nvalue', 'private密钥']) {
    assert.throws(() => check(input), error => error.code === 'INVALID_CREDENTIAL'
      && error.message.includes('TEST_API_KEY') && !error.message.includes('private'))
  }
})

const route = { provider: 'google-ai-studio', model: 'gemini-2.5-flash' }

function fixture() {
  const profiles = { [route.provider]: defaultProfile(route.provider) }
  const listeners = {}
  let source, enabled = true
  const ctx = {
    tools: { include(registry) { source = registry } },
    on(event, listener) { listeners[event] = listener },
    effect() {},
  }
  registerNativeFileTool(ctx, () => profiles, () => ({ nativeFiles: enabled }))
  return { source, listeners, disable() { enabled = false } }
}

test('0.3 scoped registry tracks the next model and shared file permission for declaration and dispatch', () => {
  const { source, disable } = fixture()
  let current
  const agent = { session: {}, model: { current: () => current } }
  assert.equal(source.get(name)?.name, name)
  assert.deepEqual(source.getAll({}), [])
  assert.deepEqual(source.getAll(agent), [])
  current = route
  assert.equal(source.get(name, agent)?.name, name)
  assert.deepEqual(source.getAll(agent), [source.get(name, agent)])
  assert.equal(source.get('unrelated', agent), undefined)
  current = { ...route, provider: 'other' }
  assert.equal(source.get(name, agent), undefined)
  current = route
  disable()
  assert.deepEqual(source.getAll(agent), [])
  assert.equal(source.get(name, agent), undefined)
})

test('0.3 nested receipts wait for successful completion of the matching parent token', () => {
  const onResult = fixture().listeners['tools/result']
  const injected = []
  const agent = { session: { id: 's' }, inject: m => injected.push(m) }
  const signal = new AbortController().signal
  const attachment = { attachmentId: 'a', name: 'a.pdf', bytes: 42 }
  const receipt = { version: 1, ...route, callId: 'nested', rootCallId: 'root', sessionId: 's', attachment }
  for (const isError of [true, false]) {
    const token = Symbol()
    onResult({ ...receipt, name, agent, signal, token: Symbol(), parent: { token, environment: {} } },
      { isError: false, content: [{ type: 'file', attachment }], meta: { googleNativeFile: receipt } })
    onResult({ token: Symbol(), agent, signal }, { isError: false })
    assert.equal(injected.length, 0)
    onResult({ token, agent, signal }, { isError })
    assert.equal(injected.length, isError ? 0 : 1)
  }
  assert.deepEqual(injected[0].source.googleNativeFile, receipt)
})

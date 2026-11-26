import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client, FrameCodec, WSClient } from '@core-workspace/infoflow-sdk-nodejs'
import { createInfoflowAdapter } from '../src/main/backend/imGateway/infoflowAdapter'
import { configureRuntimeLog, writeRuntimeLog } from '../src/main/backend/app/runtimeLog'
import { InfoflowDiagnosticLogger, infoflowFailureFields } from '../src/main/backend/imGateway/infoflowDiagnostics'
import type { GatewayAdapter, GatewayMessage } from '../src/main/backend/imGateway/gatewayTypes'

let adapter: GatewayAdapter
let socket: WSClient
const diagnostic = vi.fn()
const receive = vi.fn(async (_message: GatewayMessage) => {})
const codec = new FrameCodec({ logger: new InfoflowDiagnosticLogger() })
const raw = () => ({ MsgType: 'text', MsgId: '10', FromUserId: 'user-id', FromUserName: 'alice', Content: 'private body', CreateTime: String(Date.now() / 1000) })
const deliver = async (payload: Record<string, unknown>, method = 1, headers: { key: string; value: string }[] = []) => {
  const frame = codec.createFrame({ payload, method, headers })
  await Reflect.get(socket, 'handleMessage').call(socket, codec.encode(frame))
}
beforeEach(async () => {
  vi.useFakeTimers(); diagnostic.mockClear(); receive.mockClear()
  // Only replace the network handshake. Frame decoding, dispatch and normalization are real SDK code.
  vi.spyOn(WSClient.prototype, 'connect').mockImplementation(async function (this: WSClient) {
    socket = this
    Reflect.set(this, 'state', 'connected')
    await Reflect.get(this, 'eventDispatcher').dispatch('connected', {})
  })
  adapter = await createInfoflowAdapter({ accountId: '99', appKey: 'key', secret: 'private secret', connection: vi.fn(), diagnostic })
  await adapter.start(receive)
})
afterEach(() => { configureRuntimeLog(); adapter?.stop(); vi.restoreAllMocks(); vi.useRealTimers() })
describe('Infoflow real SDK frame diagnostics', () => {
  it.each([
    { code: 'error', errcode: 40070, errmsg: 'private reason' },
    { code: 'ok', data: { errcode: 40070, errmsg: 'private reason', token: 'private token' } }
  ])('extracts the actual SDK business error code without exposing the response %j', async response => {
    const logger = new InfoflowDiagnosticLogger(diagnostic)
    const client = new Client({ appId: 'key', appSecret: 'private secret', agentId: '99', logger })
    const httpClient = Reflect.get(client.im.message, 'httpClient')
    const post = vi.spyOn(httpClient, 'post').mockResolvedValue(response)
    const error = await client.im.message.sendToUser('tangyumin', 'private body').catch(value => value)
    expect(post).toHaveBeenCalledWith('/app/message/send', { touser: 'tangyumin', msgtype: 'text', agentid: '99', text: { content: 'private body' } })
    expect(error).toBeInstanceOf(Error)
    expect(infoflowFailureFields(error)).toEqual({ platformCode: 40070 })
    expect(diagnostic).toHaveBeenCalledWith('sdk_failed', expect.objectContaining({ platformCode: 40070 }))
    expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/private reason|private token|private secret|private body/)
  })
  it('reports idle connection summaries and stops the timer on shutdown', async () => {
    expect(diagnostic).toHaveBeenCalledWith('transport_summary', expect.objectContaining({ state: 'connected', framesReceived: 0, eventsReceived: 0 }))
    diagnostic.mockClear()
    await vi.advanceTimersByTimeAsync(30000)
    expect(diagnostic).toHaveBeenCalledWith('transport_summary', expect.objectContaining({ framesReceived: 0, businessFrames: 0, heartbeats: 0 }))
    adapter.stop(); diagnostic.mockClear()
    await vi.advanceTimersByTimeAsync(90000)
    expect(diagnostic).not.toHaveBeenCalled()
  })
  it('distinguishes real heartbeat frames from business messages and delivers text once', async () => {
    await deliver({ type: 'pong', secret: 'private secret' }, 0, [{ key: 'type', value: 'pong' }])
    await deliver(raw())
    expect(receive).toHaveBeenCalledOnce()
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ senderId: 'user-id', text: 'private body' }))
    await vi.advanceTimersByTimeAsync(30000)
    expect(diagnostic).toHaveBeenCalledWith('transport_summary', expect.objectContaining({ framesReceived: 2, businessFrames: 1, controlFrames: 1, heartbeats: 1, eventsReceived: 1 }))
    expect(diagnostic).toHaveBeenCalledWith('data_frame', { count: 1 })
    expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/private body|private secret|alice|user-id/)
  })
  it('counts data frames even when the SDK does not dispatch a message', async () => {
    await deliver({ echostr: 'private challenge' })
    await deliver({ ...raw(), MsgType: undefined })
    await vi.advanceTimersByTimeAsync(30000)
    expect(receive).not.toHaveBeenCalled()
    expect(diagnostic).toHaveBeenCalledWith('sdk_warning', { reason: 'missing_private_message_type' })
    expect(diagnostic).toHaveBeenCalledWith('transport_summary', expect.objectContaining({ framesReceived: 2, businessFrames: 2, eventsReceived: 0 }))
    expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/private body|private challenge|private secret/)
  })
  it('preserves frame counters in the actual runtime log with debug logging disabled', async () => {
    const appendFile = vi.fn(async () => {})
    configureRuntimeLog({ getLogDir: () => '/unused-test-log', isDebugEnabled: () => false, mkdir: vi.fn(async () => undefined), appendFile,
      stat: vi.fn(async () => { throw new Error('missing file') }) })
    await deliver(raw())
    await vi.advanceTimersByTimeAsync(30000)
    const summary = diagnostic.mock.calls.filter(call => call[0] === 'transport_summary').at(-1)![1]
    await writeRuntimeLog('info', 'im.gateway.transport_summary', summary)
    const line = JSON.parse((appendFile.mock.calls as unknown as [string, string][])[0][1])
    expect(line).toMatchObject({ event: 'im.gateway.transport_summary', framesReceived: 1, businessFrames: 1, eventsReceived: 1, heartbeats: 0 })
  })
  it('reports malformed binary frames without leaking bytes', async () => {
    await Reflect.get(socket, 'handleMessage').call(socket, Buffer.from('private invalid frame'))
    await vi.advanceTimersByTimeAsync(30000)
    expect(receive).not.toHaveBeenCalled()
    expect(diagnostic).toHaveBeenCalledWith('sdk_failed', expect.objectContaining({ reason: 'sdk_error' }))
    expect(diagnostic).toHaveBeenCalledWith('transport_summary', expect.objectContaining({ framesReceived: 1, businessFrames: 0, eventsReceived: 0 }))
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private invalid frame')
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventCallback } from '@core-workspace/infoflow-sdk-nodejs'
import type { GatewayAdapter, GatewayMessage } from '../src/main/backend/imGateway/gatewayTypes'

const sdk = vi.hoisted(() => ({ handlers: new Map<string, EventCallback>(), connect: vi.fn(), disconnect: vi.fn(), user: vi.fn(), group: vi.fn(), token: vi.fn(), clientOptions: {} as any, wsOptions: {} as any }))
vi.mock('@core-workspace/infoflow-sdk-nodejs', async () => {
  const { EventEmitter } = await import('node:events')
  return ({
  Logger: class {},
  Client: class { im = { message: { sendToUser: sdk.user, sendToGroup: sdk.group } }; constructor(options: any) { sdk.clientOptions = options }; getTokenManager() { return { getAccessToken: sdk.token } } },
  WSClient: class {
    eventDispatcher = new EventEmitter()
    getState() { return 'connected' }
    constructor(options: any) { sdk.wsOptions = options }
    on(name: string, handler: EventCallback) { sdk.handlers.set(name, handler); return this }
    connect() { return sdk.connect() }
    disconnect() { sdk.disconnect() }
  }
})})
import { createInfoflowAdapter, normalizeInfoflowMessage } from '../src/main/backend/imGateway/infoflowAdapter'
const event = (raw: any, chatType: 'private' | 'group' = 'private', msgType = 'text'): Parameters<EventCallback>[0] => ({ type: `${chatType}.${msgType}`, timestamp: Date.now(), data: { chatType, msgType, raw } })
const direct = () => ({ MsgId: '10', FromUserId: 'user-id', FromUserName: 'alice', Content: 'pwd', CreateTime: String(Date.now() / 1000) })
const group = () => ({ agentid: 99, groupid: 44, eventtype: 'MESSAGE_RECEIVE', message: { header: { fromuserid: 'user-id', messageid: '9223372036854775810', servertime: Date.now() }, body: [{ type: 'AT', robotid: 99 }, { type: 'TEXT', content: '/sessions' }] } })
let adapter: GatewayAdapter
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); sdk.handlers.clear(); sdk.connect.mockResolvedValue(undefined); sdk.token.mockResolvedValue('at_test') })
afterEach(() => { adapter?.stop(); vi.useRealTimers() })
const fixture = async (apiDomain?: string) => {
  const diagnostic = vi.fn(); const connection = vi.fn(); const receive = vi.fn(async (_message: GatewayMessage) => {})
  adapter = await createInfoflowAdapter({ accountId: '99', appKey: 'app-key', apiDomain, secret: 'secret', connection, diagnostic })
  return { connection, receive, diagnostic }
}
describe('Infoflow gateway', () => {
  it('distinguishes DNS, authentication, endpoint HTTP and send failures using safe metadata', async () => {
    const f = await fixture()
    const logger = sdk.wsOptions.logger
    logger.error('[TokenManager.fetchNewToken] [network] secret', { isDnsError: true, errorMessage: 'ENOTFOUND private host', token: 'private token' })
    expect(f.diagnostic).toHaveBeenCalledWith('sdk_failed', expect.objectContaining({ stage: 'auth', dnsFailure: true }))
    logger.error('[TokenManager.fetchNewToken] [business] secret', { code: 40101, message: 'private reason', data: { token: 'private token' } })
    expect(f.diagnostic).toHaveBeenCalledWith('sdk_failed', expect.objectContaining({ stage: 'auth', reason: 'auth_response_rejected', platformCode: 40101 }))
    logger.error('[TokenManager.fetchNewToken] [network]', { errorMessage: 'HTTP 401: private reason' })
    expect(f.diagnostic).toHaveBeenCalledWith('sdk_failed', expect.objectContaining({ stage: 'auth', httpStatus: 401 }))
    logger.error('[Phase 1] failure', 'getaddrinfo ENOTFOUND private host')
    expect(f.diagnostic).toHaveBeenCalledWith('sdk_failed', expect.objectContaining({ stage: 'endpoint', networkCode: 'ENOTFOUND' }))
    logger.info('  响应状态:', 403, 'private reason')
    expect(f.diagnostic).toHaveBeenCalledWith('endpoint_response', { stage: 'endpoint', httpStatus: 403 })
    logger.info('  响应 Body:', JSON.stringify({ code: 41, msg: 'private reason', data: { url: 'private url' } }))
    expect(f.diagnostic).toHaveBeenCalledWith('endpoint_failed', expect.objectContaining({ platformCode: 41 }))
    sdk.user.mockRejectedValueOnce(Object.assign(new Error('private request'), { code: 'ECONNRESET', response: { status: 502, data: { errcode: 17, secret: 'private token' } } }))
    await expect(adapter.send!(normalizeInfoflowMessage(event(direct()), '99')!, 'private message')).rejects.toThrow('SEND_FAILED')
    expect(f.diagnostic).toHaveBeenCalledWith('send_failed', { stage: 'send', networkCode: 'ECONNRESET', httpStatus: 502, platformCode: 17 })
    logger.info('Request Headers:', { Authorization: 'private token' })
    logger.error('Error Response Data:', JSON.stringify({ code: 'private secret', message: 'private reason' }))
    const logs = JSON.stringify(f.diagnostic.mock.calls)
    for (const value of ['private host', 'private token', 'private reason', 'private request', 'private message', 'private secret', 'private url']) expect(logs).not.toContain(value)
  })
  it('reports receipt and normalization rejection without recording message bodies or SDK arguments', async () => {
    const f = await fixture()
    await adapter.start(f.receive)
    expect(sdk.handlers.has('private.text')).toBe(false)
    const handle = sdk.handlers.get('*')!
    await handle(event({ ...direct(), Content: 'sensitive body' }))
    expect(f.receive).toHaveBeenCalledOnce()
    expect(f.diagnostic).toHaveBeenCalledWith('received', { chatType: 'private' })
    await handle(event({ ...direct(), FromUserId: undefined }))
    expect(f.diagnostic).toHaveBeenCalledWith('normalize_ignored', { chatType: 'private', reason: 'missing_sender_id' })
    await handle(event(direct(), 'private', 'image'))
    expect(f.diagnostic).toHaveBeenCalledWith('normalize_ignored', { chatType: 'private', reason: 'unsupported_message_type' })
    await handle(event({ ...group(), message: { ...group().message, body: [{ type: 'TEXT', content: 'sensitive body' }] } }, 'group'))
    expect(f.diagnostic).toHaveBeenCalledWith('normalize_ignored', { chatType: 'group', reason: 'bot_not_mentioned' })
    sdk.wsOptions.logger.warn('[dispatchPrivateMessage] MsgType missing', { token: 'private token' })
    sdk.wsOptions.logger.error('sensitive body', { secret: 'private secret' })
    expect(f.diagnostic).toHaveBeenCalledWith('sdk_warning', { reason: 'missing_private_message_type' })
    expect(f.diagnostic).toHaveBeenCalledWith('sdk_failed', { stage: 'sdk', reason: 'sdk_error' })
    expect(f.receive).toHaveBeenCalledOnce()
    const logs = JSON.stringify(f.diagnostic.mock.calls)
    for (const value of ['sensitive body', 'private token', 'private secret', 'app-key']) expect(logs).not.toContain(value)
    adapter.stop(); f.diagnostic.mockClear()
    await handle(event(direct()))
    expect(f.diagnostic).not.toHaveBeenCalled()
  })

  it.each([['api.im.baidu.com', 'https://api.im.baidu.com'], ['apiin.im.baidu.com', 'http://apiin.im.baidu.com'], ['custom.example.com', 'https://custom.example.com']])('uses configured domain %s for REST and socket discovery', async (domain, origin) => {
    await fixture(domain)
    expect(sdk.clientOptions.baseUrl).toBe(origin + '/api/v1')
    expect(sdk.wsOptions.baseUrl).toBe(origin)
  })

  it('connects screen refresh to the renderer using the SDK access token', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(init!.body as string)
      expect(body.receiver).toEqual({ type: 'user', id: 'user-id' })
      return new Response(JSON.stringify({ errcode: 0, data: {
        ok: true, recognized: true, updated: true, created: true,
        caller: body.caller, receiver: body.receiver, card_info: { card_id: body.card_id, revision: 1 }
      } }))
    })
    try {
      await fixture()
      const message = normalizeInfoflowMessage(event(direct()), '99')!
      const id = await adapter.sendScreen!(message, 'screen')
      expect(id).toMatch(/^aiopsterm-screen-/)
      expect(sdk.token).toHaveBeenCalledOnce()
      expect(fetcher).toHaveBeenCalledWith('https://api.im.baidu.com/api/v1/robot/card/bubble-workflow-card/render', expect.objectContaining({ headers: { Authorization: 'Bearer-at_test', 'Content-Type': 'application/json; charset=utf-8' } }))
      expect(sdk.user).not.toHaveBeenCalled()
      expect(sdk.group).not.toHaveBeenCalled()
    } finally { fetcher.mockRestore() }
  })

  it('deduplicates documented private payloads without MsgId deterministically', () => {
    const raw = { ...direct(), MsgId: undefined }
    const first = normalizeInfoflowMessage(event(raw), '99')!
    expect(first.messageId).toContain('hash:')
    expect(normalizeInfoflowMessage(event(raw), '99')!.messageId).toBe(first.messageId)
    expect(normalizeInfoflowMessage(event({ ...raw, Content: 'ls' }), '99')!.messageId).not.toBe(first.messageId)
    expect(normalizeInfoflowMessage(event({ ...raw, CreateTime: String(Number(raw.CreateTime) + 1) }), '99')!.messageId).not.toBe(first.messageId)
  })
  it('routes group text and images only to the normalized group recipient', async () => {
    await fixture()
    const message = normalizeInfoflowMessage(event(group(), 'group'), '99')!
    const sentAt: number[] = []
    sdk.group.mockImplementation(async () => { sentAt.push(Date.now()) })
    await adapter.send!(message, 'screen')
    expect(sdk.group).toHaveBeenCalledWith('44', 'screen')
    const image = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
    const pending = adapter.reply(message, { image, valid: async () => true })
    await vi.advanceTimersByTimeAsync(3100); await pending
    expect(sentAt[1] - sentAt[0]).toBeGreaterThanOrEqual(3100)
    expect(sdk.group).toHaveBeenLastCalledWith('44', image.split(',')[1], 'IMAGE')
    expect(sdk.user).not.toHaveBeenCalled()
  })
  it('surfaces a core receipt failure without logging the event or executing it again', async () => {
    const f = await fixture(); f.receive.mockRejectedValue(new Error('storage failed'))
    await adapter.start(f.receive)
    await sdk.handlers.get('*')!(event(direct()))
    expect(f.connection).toHaveBeenLastCalledWith('error', 'IM_GATEWAY_INFOFLOW_RECEIVE_FAILED')
    expect(f.receive).toHaveBeenCalledOnce()
    expect(sdk.user).not.toHaveBeenCalled()
  })
  it('bounds a stalled SDK handshake and closes the socket', async () => {
    const f = await fixture()
    sdk.connect.mockImplementation(() => new Promise(() => {}))
    const pending = adapter.start(f.receive).catch(error => error)
    await vi.advanceTimersByTimeAsync(30000)
    expect((await pending).message).toBe('IM_GATEWAY_INFOFLOW_CONNECTION_FAILED')
    expect(sdk.disconnect).toHaveBeenCalled()
    f.diagnostic.mockClear()
    await vi.advanceTimersByTimeAsync(90000)
    expect(f.diagnostic).not.toHaveBeenCalled()
  })
  it('uses the stable sender account for both private authorization and replies', () => {
    expect(normalizeInfoflowMessage(event(direct()), '99')).toMatchObject({ senderId: 'user-id', conversationId: 'user-id', messageId: 'private:user-id:10', text: 'pwd' })
  })
  it.each(['全王爱维斯', 'alice|bob', undefined])('replies to the sender account regardless of display name %s', async displayName => {
    await fixture()
    const raw = { ...direct(), FromUserId: 'tangyumin', FromUserName: displayName }
    const message = normalizeInfoflowMessage(event(raw), '99')!
    expect(message).toMatchObject({ senderId: 'tangyumin', conversationId: 'tangyumin', messageId: 'private:tangyumin:10' })
    await adapter.reply(message, 'help text')
    expect(sdk.user).toHaveBeenCalledWith('tangyumin', 'help text')
    expect(normalizeInfoflowMessage(event({ ...raw, FromUserName: 'changed name' }), '99')?.messageId).toBe(message.messageId)
  })
  it('requires exact bot mentions and preserves large message IDs as strings', () => {
    expect(normalizeInfoflowMessage(event(group(), 'group'), '99')).toMatchObject({ messageId: 'group:44:9223372036854775810', text: '/sessions' })
    const raw = group(); raw.message.body[0].robotid = 100
    expect(normalizeInfoflowMessage(event(raw, 'group'), '99')).toBeUndefined()
    raw.message.body[0].robotid = 99; raw.eventtype = 'ALL_MESSAGE_FORWARD'
    expect(normalizeInfoflowMessage(event(raw, 'group'), '99')).toBeUndefined()
  })
  it.each([{ FromUserId: 'alice|bob' }, { MsgId: '' }, { CreateTime: '' }, { agentid: 100 }, { FromUserId: '' }, { Content: {} }])('rejects ambiguous recipients and incomplete events %j', patch => {
    expect(normalizeInfoflowMessage(event({ ...direct(), ...patch }), '99')).toBeUndefined()
  })
  it('converts only a valid select command into a core action token', () => {
    const token = 'a'.repeat(36)
    expect(normalizeInfoflowMessage(event({ ...direct(), Content: `/select ${token}` }), '99')?.actionToken).toBe(token)
    expect(normalizeInfoflowMessage(event({ ...direct(), Content: '/select session-id' }), '99')?.actionToken).toBeUndefined()
  })
  it('uses App Key for SDK authentication and Agent ID for message delivery, with quiet logs', async () => {
    const f = await fixture(); await adapter.start(f.receive)
    expect(adapter.sendScreen).toBeTypeOf('function')
    expect(adapter.screenQuietMs).toBeUndefined()
    expect(sdk.clientOptions).toMatchObject({ appId: 'app-key', appSecret: 'secret', agentId: '99', timeout: 15000 })
    expect(sdk.wsOptions).toMatchObject({ appId: 'app-key', wsGateway: 'infoflow-open-gateway.baidu.com' })
    const log = vi.spyOn(console, 'log')
    sdk.wsOptions.logger.info('secret'); sdk.clientOptions.logger.error('secret')
    expect(log).not.toHaveBeenCalled(); log.mockRestore()
    await sdk.handlers.get('*')!(event(direct()))
    expect(f.receive).toHaveBeenCalledWith(expect.objectContaining({ provider: 'infoflow', text: 'pwd' }))
    adapter.stop(); await sdk.handlers.get('*')!(event(direct()))
    expect(f.receive).toHaveBeenCalledOnce()
  })
  it('sends bounded private PNGs and reports invalid images', async () => {
    await fixture()
    const message = normalizeInfoflowMessage(event(direct()), '99')!
    const image = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
    const pending = adapter.reply(message, { image, valid: async () => true })
    await vi.advanceTimersByTimeAsync(500); await pending
    expect(sdk.user).toHaveBeenLastCalledWith('user-id', { content: image.split(',')[1] }, 'image')
    const invalid = adapter.reply(message, { image: 'not a png' })
    await vi.advanceTimersByTimeAsync(1000); await invalid
    expect(sdk.user).toHaveBeenLastCalledWith('user-id', expect.stringContaining('截图发送失败'))
  })
  it('never sends an image after its binding authorization expires', async () => {
    await fixture()
    await adapter.reply(normalizeInfoflowMessage(event(direct()), '99')!, { image: 'not needed', valid: async () => false })
    expect(sdk.user).not.toHaveBeenCalled()
  })
  it('reports card failure through text without retrying the render or falling back to a token list', async () => {
    await fixture()
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ errcode: 40000 })))
    try {
      const pending = adapter.reply(normalizeInfoflowMessage(event(direct()), '99')!, { title: 'Select', text: 'Choose', buttons: [{ label: 'Host', token: 'a'.repeat(36) }] }).catch(error => error)
      await vi.advanceTimersByTimeAsync(1000)
      expect(await pending).toBeInstanceOf(Error)
      expect(request).toHaveBeenCalledOnce()
      expect(sdk.user).toHaveBeenCalledWith('user-id', expect.stringContaining('卡片发送失败'))
      expect(JSON.stringify(sdk.user.mock.calls)).not.toContain('/select')
    } finally { request.mockRestore() }
  })
  it('closes a connection that finishes after stop and ignores late connection events', async () => {
    const f = await fixture()
    let resolve!: () => void
    sdk.connect.mockImplementation(() => new Promise<void>(done => { resolve = done }))
    const pending = adapter.start(f.receive).catch(error => error)
    adapter.stop(); resolve(); await pending
    await sdk.handlers.get('connected')!({ type: 'connected', data: {} } as any)
    expect(sdk.disconnect.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(f.connection).toHaveBeenCalledTimes(1)
  })
})

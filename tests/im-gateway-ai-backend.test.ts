import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GatewayCore } from '../src/main/backend/imGateway/gatewayCore'
import { GatewayStateStore, gatewayConversationKey } from '../src/main/backend/imGateway/gatewayState'
import { TerminalAuthRequests } from '../src/main/backend/terminal/terminalAuthRequests'
import type { GatewayAiSession, GatewayCard, GatewayMessage, GatewayPolicy, GatewayReply, GatewayTerminalPort } from '../src/main/backend/imGateway/gatewayTypes'
import type { ControlTerminalSummary } from '../src/shared/contracts/control'

const now = 1800000000000
let sequence = 0
const message = (text: string, patch: Partial<GatewayMessage> = {}): GatewayMessage => ({ provider: 'infoflow', accountId: 'bot', tenantId: 'tenant', conversationId: 'chat', senderId: 'user', conversationType: 'direct', createdAt: now, messageId: String(++sequence), text, ...patch })
let core: GatewayCore
let state: GatewayStateStore
let port: GatewayTerminalPort
let policy: GatewayPolicy
let sessions: GatewayAiSession[]
let terminals: ControlTerminalSummary[]
let replies: GatewayReply[]
const key = () => gatewayConversationKey(message(''))
const receive = async (text: string, patch: Partial<GatewayMessage> = {}) => { await core.receive(message(text, patch)); await core.drain(); return replies.at(-1) }

beforeEach(() => {
  policy = { allowedUserIds: ['user', 'other'], allowedGroupIds: [], allowedAssetIds: ['ali', 'prod', 'numeric'], allowLocalTerminal: false }
  terminals = [
    { sessionId: 't1', panelId: 'p1', title: 'ali first', kind: 'ssh', assetId: 'ali', host: 'host-a', connected: true, active: false },
    { sessionId: 't2', panelId: 'p2', title: 'ali second', kind: 'ssh', assetId: 'ali', host: 'host-a', connected: true, active: true },
    { sessionId: 't3', panelId: 'p3', title: 'prod', kind: 'ssh', assetId: 'prod', host: 'host-b', connected: true, active: false }
  ]
  sessions = [
    { id: 'c1', runtimeId: 'r1', title: 'Inspect nginx', target: { sessionId: 't1', panelId: 'p1' } },
    { id: 'c2', runtimeId: 'r2', title: 'Inspect database', target: { sessionId: 't3', panelId: 'p3' } }
  ]
  port = {
    list: vi.fn(async () => terminals), hosts: vi.fn(async () => [{ id: 'ali', name: 'ali', host: 'host-a' }, { id: 'prod', name: 'prod', host: 'host-b' }, { id: 'numeric', name: '20', host: 'host-c' }]),
    write: vi.fn(async () => {}), read: vi.fn(async () => 'work screen'), screenshot: vi.fn(async () => 'data:image/png;base64,d29yaw=='),
    create: vi.fn(async assetId => { const terminal = { ...terminals[0], sessionId: 'new-work', panelId: 'new-panel', assetId }; terminals.push(terminal); return terminal }),
    ai: {
      list: vi.fn(async () => sessions),
      create: vi.fn(async target => { const session = { id: 'new-ai', runtimeId: 'new-runtime', title: 'New AI', target: { sessionId: target.sessionId, panelId: target.panelId } }; sessions.push(session); return session }),
      read: vi.fn(async () => 'AI screen'), write: vi.fn(async () => {}), screenshot: vi.fn(async () => 'data:image/png;base64,YWk='), subscribe: () => () => {}
    }
  }
  state = new GatewayStateStore(); replies = []
  core = new GatewayCore({ policy: () => policy, state, terminal: port, now: () => now, audit: vi.fn(), reply: async (_message, reply) => { replies.push(reply) } })
})
afterEach(async () => { core.stop(); await core.drain() })

describe('IM paired AI and work terminal control', () => {
  it('keeps SSH authentication on the work terminal while AI input and output remain usable', async () => {
    const auth = new TerminalAuthRequests(() => now)
    const submit = vi.fn()
    port.auth = auth
    terminals[0].status = 'connecting'
    auth.register('t1', { id: 'auth', connectionId: 'ssh', host: 'host-a', port: 22, username: 'ops', purpose: 'password', prompts: [{ prompt: 'Password:', echo: false }], attempts: 1, maxAttempts: 2, timeoutMs: 120000 }, submit, vi.fn())
    try {
      await receive('/ai'); await receive('/ai bind 1')
      await receive('/send explain')
      expect(port.ai!.write).toHaveBeenCalledWith(expect.objectContaining({ surface: 'ai' }), 'explain')
      expect(await receive('/read')).toBe('AI screen')
      const prompt = JSON.stringify(await receive('/auth'))
      const code = prompt.match(/\/auth ([a-f0-9]{16})/)![1]
      await receive(`/auth ${code} credential`)
      expect(submit).toHaveBeenCalledWith({ responses: ['credential'], rememberPassword: false })
      expect(port.ai!.write).toHaveBeenCalledTimes(1)
      await receive('/switch t'); await receive('/send pwd')
      expect(port.write).not.toHaveBeenCalled()
    } finally { auth.cancelSession('t1') }
  })
  it('preserves a newer binding when AI attachment finishes a late screen read', async () => {
    await receive('/bind t1'); await receive('/ai')
    vi.mocked(port.ai!.read).mockImplementationOnce(async () => {
      state.bind(key(), { sessionId: 't3', panelId: 'p3' })
      return 'late screen'
    })
    await receive('/ai bind 1')
    expect(state.binding(key())).toEqual({ sessionId: 't3', panelId: 'p3' })
  })
  it('requires a work terminal before creating an AI session', async () => {
    expect(await receive('/ai new')).toContain('请先')
    expect(port.ai!.create).not.toHaveBeenCalled()
  })
  it('attaches an existing AI with its original work target without changing that target', async () => {
    await receive('/bind t3'); await receive('/ai'); await receive('/ai bind 1')
    expect(state.binding(key())).toEqual({ sessionId: 't1', panelId: 'p1', ai: { id: 'c1', runtimeId: 'r1' }, surface: 'ai' })
    await receive('inspect nginx')
    expect(vi.mocked(port.ai!.write).mock.calls.map(call => call[1])).toEqual(['inspect nginx', '\r'])
    expect(port.write).not.toHaveBeenCalled()
    expect(sessions[0].target).toEqual({ sessionId: 't1', panelId: 'p1' })
  })
  it('creates once on duplicate transport delivery and keeps the new session visible to the port', async () => {
    await receive('/bind t2')
    const event = message('/ai new')
    await core.receive(event); await core.receive(event); await core.drain()
    expect(port.ai!.create).toHaveBeenCalledOnce()
    expect(state.binding(key())).toMatchObject({ sessionId: 't2', ai: { id: 'new-ai' }, surface: 'ai' })
  })
  it.each(['t', 'terminal'])('switches all I/O to the work terminal with %s', async alias => {
    await receive('/ai'); await receive('/ai bind 1'); await receive(`/switch ${alias}`)
    await receive('/send pwd'); await receive('/key up'); await receive('/interrupt')
    expect(vi.mocked(port.write).mock.calls.map(call => call[1])).toEqual(['pwd', '\x1b[A', '\x03'])
    expect(port.ai!.write).not.toHaveBeenCalled()
    expect(await receive('/read')).toBe('work screen')
    expect(await receive('/screenshot')).toMatchObject({ image: 'data:image/png;base64,d29yaw==' })
    await receive(`/switch ${alias}`)
    expect(state.binding(key())?.surface).toBe('terminal')
  })
  it.each(['c', 'ai'])('switches all I/O to the AI terminal with %s', async alias => {
    await receive('/ai'); await receive('/ai bind 1'); await receive('/switch t'); await receive(`/switch ${alias}`)
    await receive('/send answer'); await receive('/key enter'); await receive('/interrupt')
    expect(vi.mocked(port.ai!.write).mock.calls.map(call => call[1])).toEqual(['answer', '\r', '\x03'])
    expect(port.write).not.toHaveBeenCalled()
    expect(await receive('/read')).toBe('AI screen')
    expect(await receive('/screenshot')).toMatchObject({ image: 'data:image/png;base64,YWk=' })
  })
  it('toggles the active surface without changing the pair and unbinds only the IM attachment', async () => {
    await receive('/ai'); await receive('/ai bind 1')
    await receive('/switch'); expect(state.binding(key())?.surface).toBe('terminal')
    await receive('/switch'); expect(state.binding(key())?.surface).toBe('ai')
    await receive('/unbind')
    expect(state.binding(key())).toBeUndefined()
    expect(sessions).toHaveLength(2); expect(terminals).toHaveLength(3)
    await receive('unbound input')
    expect(port.write).not.toHaveBeenCalled(); expect(port.ai!.write).not.toHaveBeenCalled()
  })
  it('does not create on a switch and preserves focus when screen reads fail', async () => {
    await receive('/bind t1'); await receive('/switch c')
    expect(port.ai!.create).not.toHaveBeenCalled()
    await receive('/ai'); await receive('/ai bind 1'); await receive('/switch t')
    vi.mocked(port.ai!.read).mockRejectedValueOnce(new Error('read failed'))
    await receive('/switch c')
    expect(state.binding(key())?.surface).toBe('terminal')
  })
  it('rejects closed, retargeted and restarted AI sessions without falling through to the shell', async () => {
    await receive('/ai'); await receive('/ai bind 1')
    sessions[0] = { ...sessions[0], target: { sessionId: 't3', panelId: 'p3' } }
    await receive('dangerous if interpreted as shell')
    sessions[0] = { ...sessions[0], runtimeId: 'replacement' }
    await receive('/key enter')
    sessions = []; await receive('/send hello')
    expect(port.ai!.write).not.toHaveBeenCalled(); expect(port.write).not.toHaveBeenCalled()
    await receive('/switch t'); expect(state.binding(key())?.surface).toBe('terminal')
  })
  it('pins old AI menu buttons to exact session identities when a new list has different ordering', async () => {
    const old = await receive('/ai') as GatewayCard
    sessions.reverse(); await receive('/ai')
    await receive('', { actionToken: old.buttons[0].token })
    expect(state.binding(key())?.ai?.id).toBe('c1')
  })
  it('isolates list choices and bindings between senders', async () => {
    const card = await receive('/ai') as GatewayCard
    await receive('/ai bind 1', { senderId: 'other' })
    await receive('', { senderId: 'other', actionToken: card.buttons[0].token })
    expect(state.binding(gatewayConversationKey(message('', { senderId: 'other' })))).toBeUndefined()
    expect(port.ai!.write).not.toHaveBeenCalled()
  })
  it('does not disclose a late AI read after permissions are revoked', async () => {
    await receive('/ai'); await receive('/ai bind 1')
    vi.mocked(port.ai!.read).mockImplementationOnce(async () => { policy.allowedAssetIds = []; return 'confidential screen' })
    expect(await receive('/read')).not.toContain('confidential screen')
  })
  it('invalidates old switch buttons after the IM pair changes', async () => {
    await receive('/ai')
    const card = await receive('/ai bind 1') as GatewayCard
    await receive('/bind t3')
    expect(await receive('', { actionToken: card.buttons[1].token })).toContain('绑定已变化')
    expect(state.binding(key())?.sessionId).toBe('t3')
  })
  it('projects only the selected output source and stops the old AI subscription on switch', async () => {
    vi.useFakeTimers()
    try {
      core.stop()
      let emitAi: (data: string) => void = () => {}
      const stopAi = vi.fn()
      port.subscribe = vi.fn(() => () => {})
      port.ai!.subscribe = vi.fn((_binding, receive) => { emitAi = receive; return stopAi })
      const send = vi.fn(async () => {})
      const sendScreen = vi.fn(async () => 'screen-id')
      core = new GatewayCore({ policy: () => policy, state, terminal: port, now: () => now, audit: vi.fn(), reply: async (_message, reply) => { replies.push(reply) }, send, sendScreen })
      await receive('/ai'); await receive('/ai bind 1')
      emitAi('\x1b[H')
      await vi.advanceTimersByTimeAsync(1000)
      expect(sendScreen).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('AI screen'), undefined, expect.any(Function))
      await receive('/switch t')
      expect(stopAi).toHaveBeenCalledOnce()
      const deliveredAiScreens = sendScreen.mock.calls.length
      emitAi('\x1b[Hlate AI data')
      await vi.advanceTimersByTimeAsync(4000)
      expect(sendScreen.mock.calls.length).toBe(deliveredAiScreens)
      expect(send).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('work screen'))
      core.stop()
    } finally { vi.useRealTimers() }
  })
  it('rejects corrupt AI bindings instead of interpreting them as work-terminal input', () => {
    expect(() => state.bind(key(), { sessionId: 't1', panelId: 'p1', surface: 'ai' })).toThrow('STATE_INVALID')
    expect(() => state.bind(key(), { sessionId: 't1', panelId: 'p1', surface: 'ai', ai: { id: 'c1', runtimeId: '' } })).toThrow('STATE_INVALID')
  })
  it('changes the IM work binding without retargeting or destroying the original AI', async () => {
    await receive('/ai'); await receive('/ai bind 1'); await receive('/bind t3')
    expect(state.binding(key())).toEqual({ sessionId: 't3', panelId: 'p3' })
    expect(sessions[0].target.sessionId).toBe('t1')
  })
  it('respects a busy work terminal while still allowing input to the separate AI PTY', async () => {
    port.acquireInput = vi.fn(() => { throw new Error('busy') })
    await receive('/bind t1'); expect(await receive('/send pwd')).toContain('正在由 AI')
    expect(port.write).not.toHaveBeenCalled()
    await receive('/ai'); await receive('/ai bind 1'); await receive('/send explain')
    expect(port.ai!.write).toHaveBeenCalledWith(expect.objectContaining({ ai: { id: 'c1', runtimeId: 'r1' } }), 'explain')
  })
})

describe('IM host-name selection', () => {
  it.each(['/bind', '/new'])('paginates more than eight different assets with the same name for %s', async action => {
    const hosts = Array.from({ length: 9 }, (_, index) => ({ id: `host-${index}`, name: 'same name', host: `address-${index}` }))
    vi.mocked(port.hosts!).mockResolvedValue(hosts)
    policy.allowedAssetIds = hosts.map(host => host.id)
    terminals = hosts.map((host, index) => ({ ...terminals[0], sessionId: `t-${index}`, panelId: `p-${index}`, assetId: host.id, host: host.host }))
    const first = await receive(`${action} same name`) as GatewayCard
    expect(first.buttons.filter(button => button.kind === 'option')).toHaveLength(8)
    const next = first.buttons.find(button => button.label === '下一页')!
    const second = await receive('', { actionToken: next.token }) as GatewayCard
    expect(second.buttons.filter(button => button.kind === 'option')).toHaveLength(1)
    expect(second.buttons[0].label).toContain('address-8')
    await receive('', { actionToken: second.buttons[0].token })
    if (action === '/bind') expect(state.binding(key())?.sessionId).toBe('t-8')
    else expect(port.create).toHaveBeenCalledWith('host-8', expect.any(Function))
  })
  it('binds the first authorized matching work terminal in list order, independent of focus or title', async () => {
    await receive('/bind ALI  ')
    expect(state.binding(key())?.sessionId).toBe('t1')
    terminals[0].connected = false
    await receive('/bind ali')
    expect(state.binding(key())?.sessionId).toBe('t2')
  })
  it('keeps exact session IDs and rejects prefixes, missing hosts and revoked assets', async () => {
    await receive('/bind t3')
    await receive('/bind al'); expect(state.binding(key())?.sessionId).toBe('t3')
    policy.allowedAssetIds = ['prod']
    await receive('/bind ali'); expect(state.binding(key())?.sessionId).toBe('t3')
    expect(port.create).not.toHaveBeenCalled()
  })
  it('asks for a specific address when different assets share a host name', async () => {
    vi.mocked(port.hosts!).mockResolvedValue([{ id: 'ali', name: 'same', host: 'a' }, { id: 'prod', name: 'same', host: 'b' }])
    const card = await receive('/bind same') as GatewayCard
    expect(card.buttons).toHaveLength(2)
    expect(state.binding(key())).toBeUndefined()
    await receive('', { actionToken: card.buttons[1].token })
    expect(state.binding(key())?.sessionId).toBe('t3')
  })
  it.each([['ali', 'ali'], ['20', 'numeric']])('creates a fresh work terminal by host name %s rather than interpreting it as a menu page', async (name, asset) => {
    await receive(`/new ${name}`)
    expect(port.create).toHaveBeenCalledWith(asset, expect.any(Function))
    expect(state.binding(key())?.sessionId).toBe('new-work')
    expect(port.ai!.create).not.toHaveBeenCalled()
  })
  it('keeps the old binding when named creation fails', async () => {
    await receive('/bind t1'); vi.mocked(port.create!).mockRejectedValueOnce(new Error('failed'))
    await receive('/new ali'); expect(state.binding(key())?.sessionId).toBe('t1')
  })
})

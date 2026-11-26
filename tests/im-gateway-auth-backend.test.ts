import { mkdtemp, readFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GatewayCore } from '../src/main/backend/imGateway/gatewayCore'
import { GatewayStateStore } from '../src/main/backend/imGateway/gatewayState'
import { TerminalAuthRequests } from '../src/main/backend/terminal/terminalAuthRequests'
import type { GatewayMessage, GatewayPolicy, GatewayReply, GatewayTerminalPort } from '../src/main/backend/imGateway/gatewayTypes'
import type { ControlTerminalSummary } from '../src/shared/contracts/control'
import type { TerminalKeyboardInteractiveRequest } from '../src/shared/contracts/terminalSessions'

let directory: string
let now: number
let sequence: number
let core: GatewayCore
let auth: TerminalAuthRequests
let terminal: ControlTerminalSummary
let port: GatewayTerminalPort
let policy: GatewayPolicy
let replies: GatewayReply[]
const submit = vi.fn()
const cancel = vi.fn()
const request = (patch: Partial<TerminalKeyboardInteractiveRequest> = {}): TerminalKeyboardInteractiveRequest => ({ id: 'auth-id', connectionId: 'ssh-session', host: 'ssh.example', port: 22, username: 'deploy', purpose: 'password', prompts: [{ prompt: 'Password:', echo: false }], attempts: 1, maxAttempts: 2, timeoutMs: 120000, ...patch })
const message = (text: string, patch: Partial<GatewayMessage> = {}): GatewayMessage => ({ provider: 'infoflow', accountId: 'app', tenantId: 'tenant', conversationId: 'chat', conversationType: 'direct', senderId: 'user', messageId: String(++sequence), createdAt: now, text, ...patch })
const receive = async (text: string, patch: Partial<GatewayMessage> = {}) => { await core.receive(message(text, patch)); await core.drain(); return JSON.stringify(replies.at(-1)) }
const code = (text: string) => text.match(/\/auth ([a-f0-9]{16})/)![1]
const open = (patch: Partial<TerminalKeyboardInteractiveRequest> = {}) => auth.register('session', request(patch), submit, cancel)
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'im-auth-test-'))
  now = Date.now(); sequence = 0; submit.mockClear(); cancel.mockClear(); replies = []
  auth = new TerminalAuthRequests(() => now)
  terminal = { panelId: 'panel', sessionId: 'session', title: 'SSH tab', assetId: 'asset', kind: 'ssh', connected: true, active: false, status: 'connecting' }
  port = { auth, list: vi.fn(async () => [terminal]), write: vi.fn(async () => {}), read: vi.fn(async () => '') }
  policy = { allowedUserIds: ['user', 'second'], allowedGroupIds: ['group'], allowedAssetIds: ['asset'], allowLocalTerminal: false }
  core = new GatewayCore({ terminal: port, state: new GatewayStateStore(join(directory, 'state.json')), policy: () => policy, now: () => now, reply: async (_message, reply) => { replies.push(reply) }, audit: () => {} })
})
afterEach(async () => { core.stop(); await core.drain(); auth.cancelSession('session'); await rm(directory, { recursive: true, force: true }) })

describe('IM SSH authentication', () => {
  it('lists a pending aiossh tab and submits its password once without writing or persisting it', async () => {
    open()
    expect(await receive('/sessions')).toContain('[待认证]')
    const token = code(await receive('/bind session'))
    const incoming = message(`/auth ${token}  private-password `)
    await core.receive(incoming); await core.receive(incoming); await core.drain()
    expect(submit).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledWith({ responses: [' private-password '], rememberPassword: false })
    expect(port.write).not.toHaveBeenCalled()
    expect(JSON.stringify(replies)).not.toContain('private-password')
    expect(await readFile(join(directory, 'state.json'), 'utf8')).not.toContain('private-password')
    terminal.status = 'running'
    expect(await receive(`/auth ${token} private-password`)).toContain('过期')
    expect(port.write).not.toHaveBeenCalled()
    expect(await receive('/binding')).toContain('已连接')
  })
  it('shows a late prompt through /auth, handles jump MFA in order, and rotates the code per field', async () => {
    expect(await receive('/bind session')).toContain('仍在连接')
    open({ purpose: 'keyboard-interactive', authScope: 'jump', prompts: [{ prompt: 'Password:', echo: false }, { prompt: 'OTP:', echo: false }] })
    const first = code(await receive('/auth'))
    const next = await receive(`/auth ${first} secret-one`)
    expect(next).toContain('跳板机'); expect(next).toContain('第 2/2 项: OTP:'); expect(next).not.toContain('secret-one')
    expect(submit).not.toHaveBeenCalled()
    const second = code(next)
    expect(second).not.toBe(first)
    expect(await receive(`/auth ${first} repeated`)).toContain('过期')
    await receive(`/auth ${second} 012345`)
    expect(submit).toHaveBeenCalledWith({ responses: ['secret-one', '012345'], rememberPassword: false })
  })
  it.each(['/run pwd', '/send secret', '/key enter', '/interrupt', 'password'])('does not queue %s into an unauthenticated shell', async input => {
    await receive('/bind session')
    expect(await receive(input)).toContain('未写入终端')
    open()
    expect(await receive(input)).toContain('SSH 待认证')
    expect(port.write).not.toHaveBeenCalled()
  })
  it('requires private chat and never exposes or submits a prompt in a group', async () => {
    open()
    const group = { conversationId: 'group', conversationType: 'group' as const }
    expect(await receive('/bind session', group)).toContain('仅支持机器人私聊')
    expect(await receive('/auth', group)).not.toContain('Password:')
    await receive('/auth deadbeefdeadbeef secret', group)
    expect(submit).not.toHaveBeenCalled(); expect(port.write).not.toHaveBeenCalled()
  })
  it.each([{ senderId: 'second' }, { conversationId: 'other-chat' }, { provider: 'feishu' }])('binds the challenge to the full conversation identity %s', async patch => {
    open()
    const first = code(await receive('/bind session'))
    await receive('/bind session', patch)
    expect(await receive(`/auth ${first} secret`, patch)).toContain('过期')
    expect(submit).not.toHaveBeenCalled()
  })
  it.each(['unbind', 'replace', 'desktop', 'expire', 'asset', 'panel', 'stop', 'revoke'])('rejects outstanding input after %s', async change => {
    const cleanup = open()
    const token = code(await receive('/bind session'))
    if (change === 'unbind') { await receive('/unbind'); await receive('/bind session') }
    if (change === 'replace') open()
    if (change === 'desktop') cleanup()
    if (change === 'expire') now += 120001
    if (change === 'asset') policy.allowedAssetIds = []
    if (change === 'panel') terminal.panelId = 'replacement'
    if (change === 'stop') core.stop()
    if (change === 'revoke') policy.allowedUserIds = []
    await receive(`/auth ${token} stale-secret`)
    expect(submit).not.toHaveBeenCalled(); expect(port.write).not.toHaveBeenCalled()
  })
  it('rechecks authorization after an asynchronous binding validation', async () => {
    open()
    const token = code(await receive('/bind session'))
    vi.mocked(port.list).mockImplementationOnce(async () => [terminal]).mockImplementationOnce(async () => { policy.allowedAssetIds = []; return [terminal] })
    await receive(`/auth ${token} secret`)
    expect(submit).not.toHaveBeenCalled()
  })
  it('cancels the exact prompt, and never cancels a replacement with a stale token', async () => {
    open()
    const token = code(await receive('/bind session'))
    expect(await receive(`/auth cancel ${token}`)).toContain('已取消')
    expect(cancel).toHaveBeenCalledOnce()
    open()
    await receive(`/auth cancel ${token}`)
    expect(cancel).toHaveBeenCalledOnce()
  })
  it('offers working refresh and cancel buttons on the authentication card', async () => {
    open()
    const original = code(await receive('/bind session'))
    const card = replies.at(-1) as { buttons: { label: string; token: string }[] }
    expect(card.buttons.map(button => button.label)).toEqual(['查看认证', '取消认证'])
    expect(code(await receive('', { actionToken: card.buttons[0].token }))).toBe(original)
    const refreshed = replies.at(-1) as typeof card
    expect(await receive('', { actionToken: refreshed.buttons[1].token })).toContain('已取消')
    expect(cancel).toHaveBeenCalledOnce(); expect(submit).not.toHaveBeenCalled()
  })
  it.each(['', 'a\nb', 'a\tb', 'a'.repeat(4097)])('rejects invalid input and allows retry with the same code', async value => {
    open()
    const token = code(await receive('/bind session'))
    expect(await receive(`/auth ${token} ${value}`)).toContain('单行文字')
    expect(submit).not.toHaveBeenCalled()
    await receive(`/auth ${token} valid`)
    expect(submit).toHaveBeenCalledWith({ responses: ['valid'], rememberPassword: false })
  })
})

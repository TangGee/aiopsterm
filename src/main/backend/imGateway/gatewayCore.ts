import { keyDataForTerminal } from '@shared/terminalKeys'
import { createHash, randomBytes } from 'crypto'
import { setTimeout as settleTerminalInput } from 'node:timers/promises'
import { gatewayScreenTail } from './gatewayScreenText'
import { GatewaySshAuth } from './gatewaySshAuth'
import { GatewayOutputRelay } from './gatewayOutputRelay'
import { stripVTControlCharacters } from 'util'
import type { ControlTerminalSummary } from '@shared/contracts/control'
import { gatewayConversationKey, GatewayStateStore } from './gatewayState'
import type { GatewayAiSession, GatewayAudit, GatewayAuditFields, GatewayBinding, GatewayCard, GatewayMessage, GatewayPolicy, GatewayReply, GatewayScreenSender, GatewayTerminalPort } from './gatewayTypes'

const auditHash = (value: string) => createHash('sha256').update(value).digest('hex')

const gatewayActions = new Set(['/ai', '/switch', '/help', '/auth', '/keymap', '/sessions', '/new', '/bind', '/unbind', '/run', '/send', '/key', '/screenshot', '/read', '/interrupt', '/status', '/binding'])
export const gatewayKeyHelp = [
  '按键帮助',
  '用法: /key <按键>',
  '先绑定终端，再选择下面一条命令发送。不会额外追加回车。',
  '',
  '常用操作',
  '/key enter - 回车确认',
  '/key esc - Escape，通常用于取消或关闭菜单',
  '/key ctrl c - Ctrl+C，通常用于中断',
  '/key ctrl d - Ctrl+D，发送输入结束',
  '/key tab - Tab',
  '/key shift tab - Shift+Tab',
  '/key space - 空格',
  '/key y - 输入字符 y，不提交',
  '',
  '光标和翻页',
  '/key up - 上方向键',
  '/key down - 下方向键',
  '/key left - 左方向键',
  '/key right - 右方向键',
  '/key home - 行首',
  '/key end - 行尾',
  '/key pageup - 上一页',
  '/key pagedown - 下一页',
  '',
  '编辑和功能键',
  '/key backspace - 退格',
  '/key delete - 删除',
  '/key insert - 插入',
  '/key f1 - F1，功能键支持 f1-f12',
  '',
  '组合键示例',
  '/key ctrl shift c - Ctrl+Shift+C',
  '/key ctrl alt c - Ctrl+Alt+C',
  '/key ctrl shift up - Ctrl+Shift+上方向键',
  'ctrl、alt、shift 可组合，用空格、+ 或 - 分隔。',
  '大小写和修饰键顺序不限，每条消息只能发送一个按键。',
  '',
  '可用别名',
  'esc: escape',
  'enter: return、cr',
  'backspace: bs',
  'delete: del',
  'insert: ins',
  'up/down/left/right: arrowup/arrowdown/arrowleft/arrowright',
  'pageup/pagedown: pgup/pgdn',
  'ctrl: control、c',
  '',
  '注意',
  '按键发送给终端程序，不触发桌面复制粘贴。',
  'Ctrl+Shift 等扩展组合需要目标程序支持键盘协议。',
  '重复修饰键、未知键和 esc enter 这样的多键序列会被拒绝。'
].join('\n')
export const gatewayHelp = '/ai 查找已有 AI 终端\n/ai bind <编号> 接入已有 AI 终端\n/ai new 为绑定终端新建 AI 终端\n/switch t 切到工作终端\n/switch c 切到 AI 终端\n/switch 切换输入和输出\n/bind <主机名称或会话ID> 绑定已打开终端\n/new <主机名称> 新建并绑定工作终端\n/sessions 选择终端列表\n/new 新建终端列表\n/auth 填写绑定 SSH 的密码或验证码\n/unbind 解除绑定\n/run <单行命令> 输入并回车\n/send <文字> 仅输入\n/read 查看最近屏幕\n/screenshot 查看绑定终端截图\n/key <按键> 发送按键\n/keymap 查看完整按键映射（/help key 也可）\n/interrupt 发送 Ctrl+C\n/binding 查看当前绑定（/status 也可）\n/help 查看帮助\n绑定后普通消息和 /model 等非内置斜杠命令直接输入终端并回车。\n与网关命令重名时可用 /run 转发，例如 /run /help。\n\n' + gatewayKeyHelp

export const gatewayOutput = (text: string) => {
  const clean = stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').replace(/<at\b/gi, '< at')
  return gatewayScreenTail(clean)
}
export class GatewayCore {
  private active = true
  private queues = new Map<string, Promise<void>>()
  private terminalLocks = new Set<string>()
  private choices = new Map<string, { key: string; command: string; expires: number; audit: GatewayAuditFields; binding?: GatewayBinding }>()
  private aiChoices = new Map<string, { sessions: GatewayAiSession[]; expires: number }>()
  private disconnected = new WeakSet<GatewayBinding>()
  private relays = new Map<string, GatewayOutputRelay>()
  private sshAuth: GatewaySshAuth
  private count = 0
  private lastMessageAt?: number
  constructor(private options: {
    policy: () => GatewayPolicy
    state: GatewayStateStore
    terminal: GatewayTerminalPort
    reply: (message: GatewayMessage, text: GatewayReply) => Promise<void>
    send?: (message: GatewayMessage, text: string) => Promise<void>
    screenQuietMs?: number
    choicePageSize?: number
    sendScreen?: GatewayScreenSender
    audit: GatewayAudit
    now?: () => number
  }) { this.sshAuth = new GatewaySshAuth(options.terminal, options.now) }
  get status() { return { pending: this.count, bindings: this.options.state.bindingCount, lastMessageAt: this.lastMessageAt } }
  stop() { this.active = false; this.sshAuth.stop(); for (const relay of this.relays.values()) relay.stop(); this.choices.clear(); this.aiChoices.clear() }
  async drain() { await Promise.all([...this.queues.values(), ...[...this.relays.values()].map(relay => relay.drain())]) }
  private authorized(message: GatewayMessage) {
    const policy = this.options.policy()
    return policy.allowedUserIds.includes(message.senderId) && (message.conversationType === 'direct' || policy.allowedGroupIds.includes(message.conversationId))
  }
  private allowed(terminal: ControlTerminalSummary) {
    return terminal.connected && Boolean(terminal.sessionId) && this.assetAllowed(terminal)
  }
  private assetAllowed(terminal: ControlTerminalSummary) {
    const policy = this.options.policy()
    return (terminal.kind === 'local' ? this.localAllowed() : terminal.kind === 'ssh' && Boolean(terminal.assetId && (policy.allowedAssetIds.includes('all') || policy.allowedAssetIds.includes(terminal.assetId))))
  }
  private localAllowed() { const policy = this.options.policy(); return policy.allowLocalTerminal || policy.allowedAssetIds.includes('all') }
  private async bindingValid(message: GatewayMessage, key: string, binding: GatewayBinding, knownTerminal: ControlTerminalSummary) {
    if (!this.active || !this.authorized(message)) return false
    const current = this.options.state.binding(key)
    if (current !== binding) return false
    const terminals = await this.options.terminal.list()
    if (!this.active || !this.authorized(message) || this.options.state.binding(key) !== current || !this.assetAllowed(knownTerminal)) return false
    const terminal = terminals.find(item => item.sessionId === binding.sessionId && item.panelId === binding.panelId)
    if ((!terminal || !terminal.connected) && !this.disconnected.has(current)) {
      this.disconnected.add(current)
      this.relays.get(key)?.stop()
      try {
        await this.options.send?.(message, '绑定的终端已断开或关闭，输出回传已停止。请用 /sessions 重新选择或 /new 新建终端。此前输入是否执行完成，请在桌面确认，不会自动重发。')
      } catch { this.options.audit('reply_failed', message) }
      return false
    }
    if (binding.surface === 'ai' && !await this.aiValid(binding)) return false
    return Boolean(terminal && this.allowed(terminal) && this.options.state.binding(key) === binding && this.active && this.authorized(message))
  }
  private follow(message: GatewayMessage, key: string, binding: GatewayBinding, terminal: ControlTerminalSummary) {
    if (this.relays.has(key) || !this.options.send || !this.options.terminal.subscribe) return
    // A restored binding may first be used by /auth. Output subscriptions only
    // need routing metadata and must not retain the authentication input.
    message = { ...message, text: '' }
    this.disconnected.delete(binding)
    const relay = new GatewayOutputRelay({ terminal: this.selectedPort(binding), binding, message,
      valid: () => this.bindingValid(message, key, binding, terminal),
      send: (target, text) => this.options.send!(target, binding.ai ? `${binding.surface === 'ai' ? 'AI 终端' : '工作终端'} | ${terminal.title}\n${text}` : text),
      sendScreen: this.options.sendScreen ? (target, text, id, valid) => this.options.sendScreen!(target, binding.ai ? `${binding.surface === 'ai' ? 'AI 终端' : '工作终端'} | ${terminal.title}\n${text}` : text, id, valid) : undefined, screenQuietMs: this.options.screenQuietMs,
      failed: async () => {
        this.options.audit('output_failed', message)
        // A session may disappear while an asynchronous screen read is pending.
        await this.bindingValid(message, key, binding, terminal)
      }, stopped: () => { if (this.relays.get(key) === relay) this.relays.delete(key) }
    })
    // A newly bound terminal must not publish before its acknowledgement.
    relay.pause()
    this.relays.set(key, relay)
  }
  private bind(message: GatewayMessage, key: string, terminal: ControlTerminalSummary) {
    const previous = this.options.state.binding(key)
    const binding: GatewayBinding = { sessionId: terminal.sessionId!, panelId: terminal.panelId,
      ...(previous?.sessionId === terminal.sessionId && previous.panelId === terminal.panelId && previous.ai ? { ai: previous.ai, surface: 'terminal' } : {}) }
    this.sshAuth.clear(key)
    this.options.state.bind(key, binding)
    this.relays.get(key)?.stop(); this.relays.delete(key)
    this.follow(message, key, binding, terminal)
    this.options.audit('bound', message, '/bind', {
      ...binding, titleHash: auditHash(terminal.title),
      ...(previous ? { previousSessionId: previous.sessionId, previousPanelId: previous.panelId } : {})
    })
    if (binding.surface !== 'ai' && this.sshAuth.pending(binding)) return this.authPrompt(message, key, binding)
    if (binding.surface !== 'ai' && terminal.kind === 'ssh' && terminal.status === 'connecting') return `已绑定 ${terminal.title}，SSH 仍在连接。发送 /auth 查看密码或验证码提示，/binding 查看状态。`
    return `已绑定 ${terminal.title}。直接发送文字即可输入并回车，输出会自动回传。/sessions 切换终端，/unbind 解除绑定。`
  }
  private async namedHosts(name: string) {
    const normalized = name.trim().toLocaleLowerCase()
    const hosts = await this.options.terminal.hosts?.() || []
    const allowed = this.options.policy().allowedAssetIds
    return hosts.filter(host => host.name.trim().toLocaleLowerCase() === normalized && (allowed.includes('all') || allowed.includes(host.id)))
  }
  private namedHostCard(message: GatewayMessage, key: string, action: string, name: string, requestedPage: number, entries: { label: string; command: string }[]) {
    const size = Math.max(1, Math.min(8, Math.floor(this.options.choicePageSize || 8)))
    const page = Math.max(0, Math.min(requestedPage, Math.ceil(entries.length / size) - 1))
    const buttons: { label: string; command: string; kind?: 'option' }[] = entries.slice(page * size, (page + 1) * size).map(entry => ({ ...entry, kind: 'option' }))
    const command = `${action} named-page:`
    if (page > 0) buttons.push({ label: '上一页', command: `${command}${page - 1}:${encodeURIComponent(name)}` })
    if ((page + 1) * size < entries.length) buttons.push({ label: '下一页', command: `${command}${page + 1}:${encodeURIComponent(name)}` })
    return this.card(message, key, '选择同名主机', `请选择对应的主机地址。第 ${page + 1} 页`, buttons)
  }
  private selectedPort(binding: GatewayBinding): GatewayTerminalPort {
    if (binding.surface !== 'ai') return this.options.terminal
    const ai = this.options.terminal.ai
    if (!ai) throw new Error('IM_GATEWAY_AI_UNAVAILABLE')
    return { list: this.options.terminal.list, read: ai.read, write: ai.write, screenshot: ai.screenshot, subscribe: ai.subscribe }
  }
  private async aiValid(binding: GatewayBinding) {
    if (!binding.ai || !this.options.terminal.ai) return false
    return (await this.options.terminal.ai.list()).some(session => session.id === binding.ai!.id && session.runtimeId === binding.ai!.runtimeId && session.target.sessionId === binding.sessionId && session.target.panelId === binding.panelId)
  }
  private async handleAi(message: GatewayMessage, key: string, argument: string, terminals: ControlTerminalSummary[]): Promise<GatewayReply> {
    const ai = this.options.terminal.ai
    if (!ai) return '当前版本不支持内嵌 AI 终端接入。'
    const previousBinding = this.options.state.binding(key)
    let selected: GatewayAiSession | undefined
    if (argument.trim() === 'new') {
      const binding = this.options.state.binding(key)
      const terminal = binding && terminals.find(item => item.sessionId === binding.sessionId && item.panelId === binding.panelId)
      if (!binding || !terminal) return '请先用 /sessions 或 /bind <主机名称> 绑定工作终端，再发送 /ai new。'
      selected = await ai.create(binding, () => this.active && this.authorized(message) && this.options.state.binding(key) === binding && this.assetAllowed(terminal))
      if (!this.active || !this.authorized(message) || this.options.state.binding(key) !== binding) return '绑定已变化，新 AI 终端未接入此对话。'
    } else if (argument.startsWith('pick ') && message.actionToken) {
      selected = JSON.parse(decodeURIComponent(argument.slice(5))) as GatewayAiSession
    } else if (argument.startsWith('bind ')) {
      const choices = this.aiChoices.get(key)
      const index = Number(argument.slice(5).trim()) - 1
      if (!choices || choices.expires < (this.options.now?.() ?? Date.now()) || !Number.isInteger(index) || index < 0) return 'AI 列表已过期或编号无效，请重新发送 /ai。'
      selected = choices.sessions[index]
      if (!selected) return 'AI 编号不存在，请重新发送 /ai。'
    } else {
      const query = argument.startsWith('page:') ? '' : argument.replace(/^list(?:\s+|$)/, '').trim().toLocaleLowerCase()
      const cached = this.aiChoices.get(key)
      const source = argument.startsWith('page:') && cached && cached.expires >= (this.options.now?.() ?? Date.now()) ? cached.sessions : await ai.list()
      const sessions = source.filter(item => terminals.some(terminal => terminal.sessionId === item.target.sessionId && terminal.panelId === item.target.panelId))
        .filter(item => !query || `${item.title} ${terminals.find(t => t.sessionId === item.target.sessionId)?.title || ''}`.toLocaleLowerCase().includes(query)).map(item => ({ ...item, target: { ...item.target } }))
      if (!this.active || !this.authorized(message)) throw new Error('IM_GATEWAY_STOPPED')
      for (const [choiceKey, choice] of this.aiChoices) if (choice.expires < (this.options.now?.() ?? Date.now())) this.aiChoices.delete(choiceKey)
      if (this.aiChoices.size >= 1000) this.aiChoices.delete(this.aiChoices.keys().next().value!)
      this.aiChoices.set(key, { sessions, expires: (this.options.now?.() ?? Date.now()) + 600000 })
      const size = Math.max(1, Math.min(8, this.options.choicePageSize || 8))
      const page = argument.startsWith('page:') ? Math.max(0, Math.min(Math.floor(Number(argument.slice(5))) || 0, Math.max(0, Math.ceil(sessions.length / size) - 1))) : 0
      const buttons = sessions.slice(page * size, (page + 1) * size).map((item, offset) => ({ label: `${page * size + offset + 1}. ${item.title} (${terminals.find(t => t.sessionId === item.target.sessionId)?.title || ''})`, command: `/ai pick ${encodeURIComponent(JSON.stringify(item))}`, kind: 'option' as const }))
      const navigation: { label: string; command: string; kind?: 'option' }[] = [...buttons]
      if (page > 0) navigation.push({ label: '上一页', command: `/ai page:${page - 1}` })
      if ((page + 1) * size < sessions.length) navigation.push({ label: '下一页', command: `/ai page:${page + 1}` })
      return this.card(message, key, '选择 AI 终端', sessions.length ? '选择已有会话，或发送 /ai bind <编号>。/ai new 为已绑定终端新建会话。' : '没有可接入的运行中 AI 终端。先绑定工作终端，再发送 /ai new；历史会话可在桌面恢复后接入。', navigation)
    }
    const terminal = terminals.find(item => item.sessionId === selected!.target.sessionId && item.panelId === selected!.target.panelId)
    if (!terminal) return 'AI 终端对应的工作终端不可用或未授权。'
    const binding: GatewayBinding = { sessionId: terminal.sessionId!, panelId: terminal.panelId, ai: { id: selected.id, runtimeId: selected.runtimeId }, surface: 'ai' }
    if (!await this.aiValid(binding)) return 'AI 终端已关闭或改绑，请重新发送 /ai。'
    await ai.read(binding)
    if (!this.active || !this.authorized(message) || !this.assetAllowed(terminal) || this.options.state.binding(key) !== previousBinding || !await this.aiValid(binding)) return '绑定或权限已变化，未接入 AI 终端。'
    this.sshAuth.clear(key)
    this.options.state.bind(key, binding)
    this.relays.get(key)?.stop(); this.relays.delete(key)
    this.follow(message, key, binding, terminal)
    return this.card(message, key, '当前操作：AI 终端', `已接入 ${selected.title}。绑定工作终端：${terminal.title} (${terminal.host || 'Local'})。输入和输出一起切换。`, [{ label: '工作终端', command: '/switch t' }, { label: 'AI 终端', command: '/switch c' }])
  }
  private async switchSurface(message: GatewayMessage, key: string, argument: string, terminals: ControlTerminalSummary[]): Promise<GatewayReply> {
    const previous = this.options.state.binding(key)
    const terminal = previous && terminals.find(item => item.sessionId === previous.sessionId && item.panelId === previous.panelId)
    if (!previous || !terminal) return '请先绑定工作终端。'
    const target = argument.trim().toLowerCase()
    if (target && !['t', 'c', 'terminal', 'ai'].includes(target)) return '用法：/switch、/switch t 或 /switch c。'
    const surface = target ? ['t', 'terminal'].includes(target) ? 'terminal' : 'ai' : previous.surface === 'ai' ? 'terminal' : 'ai'
    if (surface === 'ai' && !await this.aiValid(previous)) return '尚未接入有效的 AI 终端，请用 /ai 选择或 /ai new 新建。'
    const binding: GatewayBinding = { ...previous, surface }
    await this.selectedPort(binding).read(binding)
    if (!this.active || !this.authorized(message) || !this.assetAllowed(terminal) || this.options.state.binding(key) !== previous || surface === 'ai' && !await this.aiValid(binding)) return '绑定或权限已变化，未切换。'
    this.options.state.bind(key, binding)
    this.relays.get(key)?.stop(); this.relays.delete(key)
    this.follow(message, key, binding, terminal)
    return this.card(message, key, `当前操作：${surface === 'ai' ? 'AI 终端' : '工作终端'}`, `绑定工作终端：${terminal.title} (${terminal.host || 'Local'})。输入和输出一起切换。`, [{ label: '工作终端', command: '/switch t' }, { label: 'AI 终端', command: '/switch c' }])
  }
  private authPrompt(message: GatewayMessage, key: string, binding: GatewayBinding, command = '/auth'): string | GatewayCard {
    if (message.conversationType !== 'direct') return 'SSH 认证仅支持机器人私聊。请在私聊中用 /sessions 选择该终端，再发送 /auth。'
    const text = this.sshAuth.handle(key, binding, command)
    const cancel = this.sshAuth.cancelCommand(key)
    return cancel ? this.card(message, key, 'SSH 认证', text, [{ label: '查看认证', command: '/auth' }, { label: '取消认证', command: cancel }]) : text
  }
  private card(message: GatewayMessage, key: string, title: string, text: string, buttons: { label: string; command: string; kind?: 'option' }[]): GatewayCard {
    const now = this.options.now?.() ?? Date.now()
    for (const [token, entry] of this.choices) if (entry.expires < now) this.choices.delete(token)
    while (this.choices.size + buttons.length > 2000) this.choices.delete(this.choices.keys().next().value!)
    return { title, text, buttons: buttons.map(button => {
      const token = randomBytes(18).toString('hex')
      const label = gatewayOutput(button.label).slice(0, 100)
      const action = button.command.split(' ', 1)[0]
      const audit = { sourceMessageId: message.messageId, choiceId: auditHash(token), labelHash: auditHash(label),
        ...(action === '/bind' ? { selectedSessionId: button.command.slice(6) } : {}) }
      this.choices.set(token, { key, command: button.command, expires: now + 600000, audit, ...(action === '/switch' ? { binding: this.options.state.binding(key) } : {}) })
      this.options.audit('choice_created', message, action, audit)
      return { label, token, ...(button.kind ? { kind: button.kind } : {}) }
    }) }
  }
  async receive(message: GatewayMessage): Promise<void> {
    const now = this.options.now?.() ?? Date.now()
    if (!message || !['provider', 'accountId', 'tenantId', 'conversationId', 'senderId', 'messageId'].every(field => {
      const value = message[field as keyof GatewayMessage]
      return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\x00-\x1f]/.test(value)
    }) || typeof message.text !== 'string' || !['direct', 'group'].includes(message.conversationType)) return
    const ignored = (reason: string) => this.options.audit('ignored', message, undefined, { reason })
    if (!this.active) { ignored('not_active'); return }
    if (!this.options.policy().allowedUserIds.includes(message.senderId)) { ignored('user_not_allowed'); return }
    if (!this.authorized(message)) { ignored('group_not_allowed'); return }
    if (!Number.isFinite(message.createdAt)) { ignored('invalid_timestamp'); return }
    if (now - message.createdAt > 300000) { ignored('expired'); return }
    if (message.createdAt > now + 60000) { ignored('future_timestamp'); return }
    if (this.count >= 32) { ignored('busy'); throw new Error('IM_GATEWAY_BUSY') }
    if (!this.options.state.claim(message, now)) { ignored('duplicate'); return }
    const key = gatewayConversationKey(message)
    this.lastMessageAt = now
    this.count += 1
    const pending = (this.queues.get(key) || Promise.resolve()).then(async () => {
      if (!this.active || !this.authorized(message)) return
      const previousRelay = this.relays.get(key)
      previousRelay?.pause()
      // Finish an already submitted send before a newer reply. Slow screen reads
      // are invalidated by pause and do not block processing the user's request.
      await previousRelay?.drainDelivery()
      try {
        if (!this.active || !this.authorized(message)) return
        const action = message.text.trim().split(/\s/, 1)[0]
        this.options.audit('accepted', message, gatewayActions.has(action) ? action : 'unknown')
        let reply: GatewayReply | null
        try { reply = await this.handle(message, key) } catch { reply = '操作失败或终端已断开，请在桌面检查连接，再用 /sessions 重新选择。新建的 tab 会保留在桌面。'; this.options.audit('operation_failed', message) }
        if (!this.active || reply === null || !this.authorized(message)) return
        try { await this.options.reply(message, typeof reply === 'string' ? gatewayOutput(reply) : reply); this.options.audit('replied', message) }
        catch { this.options.audit('reply_failed', message) }
      } finally { this.relays.get(key)?.resume() }
    }).finally(() => {
      this.count -= 1
      if (this.queues.get(key) === pending) this.queues.delete(key)
    })
    this.queues.set(key, pending)
    // Acknowledge transport delivery after the durable receipt, before slow terminal work.
    void pending.catch(() => {})
  }
  private async handle(message: GatewayMessage, key: string): Promise<GatewayReply | null> {
    let text = message.text
    if (message.actionToken) {
      const choice = this.choices.get(message.actionToken)
      if (!choice || choice.key !== key || choice.expires < (this.options.now?.() ?? Date.now())) return '卡片已过期，请重新发送 /sessions。'
      this.choices.delete(message.actionToken)
      const current = this.options.state.binding(key)
      if (choice.binding && (current?.sessionId !== choice.binding.sessionId || current.panelId !== choice.binding.panelId || current.ai?.id !== choice.binding.ai?.id || current.ai?.runtimeId !== choice.binding.ai?.runtimeId)) return '绑定已变化，请用 /status 查看当前操作对象。'
      text = choice.command
      this.options.audit('choice_selected', message, text.split(' ', 1)[0], choice.audit)
    }
    const match = text.trim().match(/^(\/\w+)(?:\s+([\s\S]*))?$/)
    const action = match && gatewayActions.has(match[1]) ? match[1] : ''
    let argument = action ? match?.[2] || '' : ''
    let namedPage = 0
    if (message.actionToken && (action === '/bind' || action === '/new') && argument.startsWith('named-page:')) {
      const page = argument.match(/^named-page:(\d+):([\s\S]*)$/)
      if (!page) return '卡片参数无效，请重新选择。'
      namedPage = Number(page[1])
      argument = decodeURIComponent(page[2])
    }
    if (action === '/keymap' || action === '/help' && argument.trim().toLowerCase() === 'key') return gatewayKeyHelp
    if (action === '/help') return gatewayHelp
    if (action === '/unbind') { this.sshAuth.clear(key); this.aiChoices.delete(key); this.options.state.bind(key); this.relays.get(key)?.stop(); this.relays.delete(key); return '已解除绑定。' }
    const terminals = (await this.options.terminal.list()).filter(item => this.allowed(item))
    if (!this.active || !this.authorized(message)) throw new Error('IM_GATEWAY_STOPPED')
    if (action === '/ai') return this.handleAi(message, key, argument, terminals)
    if (action === '/switch') return this.switchSurface(message, key, argument, terminals)
    if (action === '/sessions' || action === '/new' && (!argument || argument.startsWith('page:'))) {
      const entries: { label: string; command: string }[] = []
      if (action === '/sessions') {
        for (const item of terminals) entries.push({ label: `${item.title} (${item.host || 'Local'})${this.sshAuth.pending({ sessionId: item.sessionId!, panelId: item.panelId }) ? ' [待认证]' : item.kind === 'ssh' && item.status === 'connecting' ? ' [连接中]' : ''}`, command: `/bind ${item.sessionId}` })
      } else {
        if (this.localAllowed()) entries.push({ label: '新建本机终端', command: '/new open:local' })
        for (const host of await this.options.terminal.hosts?.() || []) {
          const allowed = this.options.policy().allowedAssetIds
          if (allowed.includes('all') || allowed.includes(host.id)) entries.push({ label: `${host.name} (${host.host})`, command: `/new open:asset:${host.id}` })
        }
      }
      const pageSize = Math.max(1, Math.min(8, Math.floor(this.options.choicePageSize || 8)))
      const page = Math.max(0, Math.min(Math.floor(Number(argument.replace(/^page:/, ''))) || 0, Math.max(0, Math.ceil(entries.length / pageSize) - 1)))
      const start = Math.floor(page) * pageSize
      const buttons: { label: string; command: string; kind?: 'option' }[] = entries.slice(start, start + pageSize).map(entry => ({ ...entry, kind: 'option' }))
      if (start > 0) buttons.push({ label: '上一页', command: `${action} ${action === '/new' ? 'page:' : ''}${page - 1}` })
      if (start + pageSize < entries.length) buttons.push({ label: '下一页', command: `${action} ${action === '/new' ? 'page:' : ''}${page + 1}` })
      buttons.push({ label: action === '/sessions' ? '新建终端' : '已打开的终端', command: action === '/sessions' ? '/new' : '/sessions' })
      return this.card(message, key, action === '/sessions' ? '选择终端' : '新建终端', entries.length ? `选择对应项即可绑定并开始对话。第 ${page + 1} 页` : '暂无可用终端，可新建或在桌面检查授权和连接。', buttons)
    }
    if (action === '/new') {
      let assetId = argument.startsWith('open:asset:') ? argument.slice(11) : undefined
      if (!argument.startsWith('open:')) {
        const hosts = await this.namedHosts(argument)
        if (hosts.length > 1) return this.namedHostCard(message, key, action, argument, namedPage, hosts.map(host => ({ label: `${host.name} (${host.host})`, command: `/new open:asset:${host.id}` })))
        if (!hosts.length) return '没有找到已授权的同名主机，请用 /new 选择。'
        assetId = hosts[0].id
      }
      const allowed = this.options.policy().allowedAssetIds
      if (assetId ? !allowed.includes('all') && !allowed.includes(assetId) : argument !== 'open:local' || !this.localAllowed()) return '此终端未授权。'
      if (!this.options.terminal.create) return '当前终端服务不支持创建。'
      const terminal = await this.options.terminal.create(assetId, () => this.active && this.authorized(message) && (assetId ? this.options.policy().allowedAssetIds.some(id => id === 'all' || id === assetId) : this.localAllowed()))
      if (!this.active || !this.authorized(message) || !this.allowed(terminal)) throw new Error('IM_GATEWAY_STOPPED')
      return this.bind(message, key, terminal)
    }
    if (action === '/bind') {
      let terminal = terminals.find(item => item.sessionId === argument)
      if (!terminal) {
        const hosts = await this.namedHosts(argument)
        const matches = terminals.filter(item => hosts.some(host => host.id === item.assetId))
        if (new Set(matches.map(item => item.assetId)).size > 1) return this.namedHostCard(message, key, action, argument, namedPage, matches.filter((item, index) => matches.findIndex(other => other.assetId === item.assetId) === index).map(item => ({ label: `${item.title} (${item.host || item.assetName || ''})`, command: `/bind ${item.sessionId}` })))
        terminal = matches[0]
      }
      if (!terminal?.sessionId) return '终端不存在、未授权或已断开，请用 /sessions 重新选择。'
      if (!this.active || !this.authorized(message) || !this.assetAllowed(terminal)) throw new Error('IM_GATEWAY_STOPPED')
      return this.bind(message, key, terminal)
    }
    const binding = this.options.state.binding(key)
    const terminal = binding && terminals.find(item => item.sessionId === binding.sessionId && item.panelId === binding.panelId)
    if (!binding) return '没有可用的绑定，请发送 /sessions 并点击卡片选择终端。'
    if (!terminal) {
      this.sshAuth.clear(key)
      this.relays.get(key)?.stop()
      return '绑定的终端已断开、关闭或不再授权，本条消息未写入终端。请发送 /sessions 重新选择，或 /new 新建终端。'
    }
    if (binding.surface === 'ai' && !await this.aiValid(binding)) { this.relays.get(key)?.stop(); return 'AI 终端已关闭、改绑或失效，请用 /ai 重新选择，或 /switch t 返回工作终端。' }
    this.follow(message, key, binding, terminal)
    if (action === '/auth') {
      if (!await this.bindingValid(message, key, binding, terminal)) { this.sshAuth.clear(key); return '绑定或权限已变化，本条认证输入未提交。' }
      return this.authPrompt(message, key, binding, text)
    }
    if (binding.surface !== 'ai' && this.sshAuth.pending(binding)) return this.authPrompt(message, key, binding)
    if (binding.surface !== 'ai' && terminal.kind === 'ssh' && terminal.status && terminal.status !== 'running') return `当前绑定 ${terminal.title}，SSH ${terminal.status === 'connecting' ? '仍在连接，发送 /auth 查看密码或验证码提示' : '尚未就绪，请在桌面检查连接'}。本条消息未写入终端。`
    if ((action === '/status' || action === '/binding') && binding.ai) return `当前操作：${binding.surface === 'ai' ? 'AI 终端' : '工作终端'}。工作终端：${terminal.title} (${terminal.host || 'Local'})。AI 会话：${binding.ai.id}。/switch t 查看并操作工作终端，/switch c 查看并操作 AI 终端。`
    if (action === '/status' || action === '/binding') return `当前绑定：${terminal.title}。${terminal.kind === 'local' ? '本机终端' : `SSH 主机：${terminal.host || terminal.title}`}，已连接。普通消息会输入此终端，/unbind 解除绑定。`
    const port = this.selectedPort(binding)
    const lockId = binding.surface === 'ai' ? `ai:${binding.ai!.runtimeId}` : binding.sessionId
    if (this.terminalLocks.has(lockId)) return '该终端正在处理另一条网关请求，请稍后重试。'
    this.terminalLocks.add(lockId)
    let releaseInput: (() => void) | undefined
    try {
      if (!['/read', '/screenshot'].includes(action)) {
        try { releaseInput = port.acquireInput?.(binding) } catch { return '该工作终端正在由 AI 操作，请等待命令结束后重试。' }
      }
      if (!await this.bindingValid(message, key, binding, terminal)) return '绑定、权限或连接已变化，本条消息未写入。'
      if (action === '/screenshot') {
        if (!port.screenshot) return '当前版本不支持终端截图，请更新并重启软件。'
        const image = await port.screenshot(binding)
        const valid = () => this.bindingValid(message, key, binding, terminal)
        if (!await valid()) return '绑定已变化或终端已断开，截图未发送，请用 /sessions 重新选择。'
        return { image, valid }
      }
      if (action === '/read') {
        const output = await port.read(binding)
        return await this.bindingValid(message, key, binding, terminal) ? output || '终端屏幕为空。' : '绑定或权限已变化，未发送屏幕。'
      }
      if (action === '/key') {
        const name = argument.trim()
        const keyData = name.length <= 40 && !/[\x00-\x1f\x7f]/.test(argument) ? keyDataForTerminal(name) : null
        if (!keyData) return '无效按键。示例：/key esc、/key ctrl c、/key ctrl shift c、/key enter、/key tab、/key up；每条消息只发送一个按键。'
        await port.write(binding, keyData.data)
        return `已发送按键 ${name}，不额外回车。`
      }
      if (action === '/interrupt') { await port.write(binding, '\x03'); return '已发送 Ctrl+C。使用 /read 查看当前屏幕。' }
      const input = action ? argument : text.replace(/\r\n?/g, '\n')
      const invalid = action ? /[\x00-\x1f\x7f]/.test(input) : /[\x00-\x08\x0b-\x1f\x7f]/.test(input)
      if (!input || invalid) return '输入为空或含控制字符；/run 和 /send 只接受单行文字。'
      const data = !action && /[\n\t]/.test(input) ? `\x1b[200~${input}\x1b[201~` : input
      await port.write(binding, data)
      if (action !== '/send') {
        // Interactive editors can treat an Enter in the same input burst as pasted text.
        // Keep the terminal lock until one separate submit, and recheck delayed authority.
        await settleTerminalInput(200)
        if (!await this.bindingValid(message, key, binding, terminal)) return '文字已输入，但绑定、权限或连接已变化，未发送回车。请在桌面检查输入状态。'
        await port.write(binding, '\r')
      }
      if (!action) return null
      return action === '/run' ? '已输入并回车，不代表命令执行完成。使用 /read 查看输出。' : '已输入文字，尚未回车。'
    } finally { releaseInput?.(); this.terminalLocks.delete(lockId) }
  }
}

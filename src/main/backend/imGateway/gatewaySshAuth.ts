import { randomBytes } from 'crypto'
import { stripVTControlCharacters } from 'util'
import type { GatewayBinding, GatewayTerminalPort } from './gatewayTypes'
import type { TerminalAuthRequest } from '../terminal/terminalAuthRequests'

type Challenge = {
  binding: GatewayBinding
  request: TerminalAuthRequest
  code: string
  responses: string[]
  timer: NodeJS.Timeout
}
const safeLabel = (value: string) => stripVTControlCharacters(value).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 300)

export class GatewaySshAuth {
  private challenges = new Map<string, Challenge>()
  constructor(private port: GatewayTerminalPort, private now: () => number = Date.now) {}
  clear(key: string) {
    const challenge = this.challenges.get(key)
    if (challenge) { clearTimeout(challenge.timer); challenge.responses.fill(''); this.challenges.delete(key) }
  }
  stop() { for (const key of this.challenges.keys()) this.clear(key) }
  cancelCommand(key: string) {
    const challenge = this.challenges.get(key)
    return challenge ? `/auth cancel ${challenge.code}` : undefined
  }
  pending(binding: GatewayBinding) { return this.port.auth?.current(binding.sessionId) }
  private prompt(challenge: Challenge) {
    const { request, code, responses } = challenge
    return [
      `SSH 待认证: ${safeLabel(request.username)}@${safeLabel(request.host)}:${request.port}${request.authScope === 'jump' ? ' (跳板机)' : ''}`,
      `第 ${responses.length + 1}/${request.prompts.length} 项: ${safeLabel(request.prompts[responses.length].prompt)}`,
      ...(request.instructions ? [safeLabel(request.instructions)] : []),
      `发送 /auth ${code} 你的输入`,
      `取消本次认证: /auth cancel ${code}`,
      '输入只用于这次认证，不写入终端、不记住密码。聊天平台可能保留消息，请仅在机器人私聊中操作。'
    ].join('\n')
  }
  handle(key: string, binding: GatewayBinding, command: string) {
    const request = this.pending(binding)
    let challenge = this.challenges.get(key)
    if (challenge && (challenge.binding.sessionId !== binding.sessionId || challenge.binding.panelId !== binding.panelId || challenge.request.nonce !== request?.nonce || challenge.request.expiresAt <= this.now())) {
      this.clear(key); challenge = undefined
    }
    if (/^\s*\/auth\s*$/.test(command)) {
      if (!request) return '当前没有待填写的 SSH 认证弹窗。连接中的终端请稍后发送 /auth；连接状态用 /binding 查看。'
      if (!request.prompts.length || request.prompts.length > 8) return '此认证提示不支持远程填写，请在桌面处理。'
      if (!challenge) {
        while (this.challenges.size >= 128) this.clear(this.challenges.keys().next().value!)
        challenge = { binding: { ...binding }, request, code: randomBytes(8).toString('hex'), responses: [], timer: setTimeout(() => this.clear(key), Math.max(1, request.expiresAt - this.now())) }
        challenge.timer.unref()
        this.challenges.set(key, challenge)
      }
      return this.prompt(challenge)
    }
    const cancel = command.match(/^\s*\/auth\s+cancel\s+([a-f0-9]{16})\s*$/)
    // Consume one separator only: spaces in a password must remain unchanged.
    const answer = command.match(/^\s*\/auth\s+([a-f0-9]{16}) ([\s\S]*)$/)
    if (!challenge || (cancel?.[1] || answer?.[1]) !== challenge.code) return '认证指令已过期或不属于当前绑定。请发送 /auth 获取提示；本条消息未写入终端。'
    if (cancel) {
      this.clear(key)
      return this.port.auth!.cancel(binding.sessionId, request!.nonce) ? '已取消本次 SSH 认证。' : '认证请求已结束，请发送 /auth 查看。'
    }
    const value = answer![2]
    if (!value || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) return '认证输入须为 1 至 4096 个字符的单行文字，请使用同一认证指令重试。'
    challenge.responses.push(value)
    if (challenge.responses.length < request!.prompts.length) {
      challenge.code = randomBytes(8).toString('hex')
      return this.prompt(challenge)
    }
    const responses = [...challenge.responses]
    this.clear(key)
    try {
      return this.port.auth!.submit(binding.sessionId, request!.nonce, responses)
        ? '认证输入已提交，尚不代表连接成功。请用 /binding 查看连接状态；如需下一轮密码或验证码，发送 /auth。'
        : '认证请求已结束或被桌面处理，本条输入未提交。请发送 /auth 查看。'
    } finally { responses.fill('') }
  }
}

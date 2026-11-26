import { randomUUID } from 'crypto'
import type { TerminalKeyboardInteractiveRequest, TerminalKeyboardInteractiveResponse } from '@shared/contracts/terminalSessions'

export type TerminalAuthRequest = TerminalKeyboardInteractiveRequest & { sessionId: string; nonce: string; expiresAt: number }

// Only desktop terminal sessions register here. External MCP connections keep
// their own authentication permissions and are not exposed to the IM gateway.
export class TerminalAuthRequests {
  private pending = new Map<string, {
    request: TerminalAuthRequest
    submit: (response: TerminalKeyboardInteractiveResponse) => void
    cancel: () => void
  }>()
  constructor(private now: () => number = Date.now) {}
  register(sessionId: string, request: TerminalKeyboardInteractiveRequest, submit: (response: TerminalKeyboardInteractiveResponse) => void, cancel: () => void) {
    this.cancelSession(sessionId)
    const entry = { request: { ...request, prompts: request.prompts.map(prompt => ({ ...prompt })), sessionId, nonce: randomUUID(), expiresAt: this.now() + request.timeoutMs }, submit, cancel }
    this.pending.set(sessionId, entry)
    return () => { if (this.pending.get(sessionId) === entry) this.pending.delete(sessionId) }
  }
  current(sessionId: string): TerminalAuthRequest | undefined {
    const request = this.pending.get(sessionId)?.request
    return request && request.expiresAt > this.now() ? { ...request, prompts: request.prompts.map(prompt => ({ ...prompt })) } : undefined
  }
  submit(sessionId: string, nonce: string, responses: string[]): boolean {
    const entry = this.pending.get(sessionId)
    if (!entry || entry.request.nonce !== nonce || !this.current(sessionId)) return false
    if (!responses.length || responses.length !== entry.request.prompts.length || responses.some(value => typeof value !== 'string' || !value.length || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value))) return false
    this.pending.delete(sessionId)
    entry.submit({ responses: [...responses], rememberPassword: false })
    return true
  }
  cancel(sessionId: string, nonce: string): boolean {
    const entry = this.pending.get(sessionId)
    if (!entry || entry.request.nonce !== nonce || !this.current(sessionId)) return false
    this.pending.delete(sessionId)
    entry.cancel()
    return true
  }
  cancelSession(sessionId: string) {
    const entry = this.pending.get(sessionId)
    if (!entry) return
    this.pending.delete(sessionId)
    entry.cancel()
  }
}

export const terminalAuthRequests = new TerminalAuthRequests()

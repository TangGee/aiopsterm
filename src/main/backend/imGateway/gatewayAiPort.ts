import type { ControlResponse } from '@shared/contracts/control'
import type { GatewayAiPort, GatewayAiSession, GatewayBinding } from './gatewayTypes'

type Invoke = (method: string, params?: Record<string, unknown>) => Promise<ControlResponse>
const validSession = (value: unknown): value is GatewayAiSession => {
  const item = value as GatewayAiSession | undefined
  return Boolean(item && typeof item.id === 'string' && item.id && typeof item.runtimeId === 'string' && item.runtimeId && typeof item.title === 'string' && typeof item.target?.sessionId === 'string' && item.target.sessionId && typeof item.target.panelId === 'string' && item.target.panelId)
}

export const createGatewayAiPort = (invoke: Invoke): GatewayAiPort => {
  const request = async (method: string, binding: GatewayBinding, extra: Record<string, unknown> = {}) => {
    if (!binding.ai) throw new Error('IM_GATEWAY_AI_NOT_BOUND')
    const response = await invoke(`im.ai.${method}`, { ...binding, ...extra })
    const session = response.data?.session
    if (!response.ok || !validSession(session) || session.id !== binding.ai.id || session.runtimeId !== binding.ai.runtimeId || session.target.sessionId !== binding.sessionId || session.target.panelId !== binding.panelId) throw new Error('IM_GATEWAY_AI_CHANGED')
    return response.data!
  }
  return {
    list: async () => {
      const response = await invoke('im.ai.list')
      if (!response.ok || !Array.isArray(response.data?.sessions)) throw new Error('IM_GATEWAY_AI_UNAVAILABLE')
      return response.data.sessions.filter(validSession)
    },
    create: async (target, active) => {
      if (!active()) throw new Error('IM_GATEWAY_STOPPED')
      const response = await invoke('im.ai.create', { sessionId: target.sessionId, panelId: target.panelId, timeoutMs: 30000 })
      const session = response.data?.session
      if (!active() || !response.ok || !validSession(session) || session.target.sessionId !== target.sessionId || session.target.panelId !== target.panelId) throw new Error('IM_GATEWAY_AI_CREATE_FAILED')
      return session
    },
    write: async (binding, text) => { await request('write', binding, { text }) },
    read: async binding => {
      const data = await request('read', binding)
      if (typeof data.text !== 'string') throw new Error('IM_GATEWAY_AI_READ_FAILED')
      return data.text
    },
    screenshot: async binding => {
      const data = await request('screenshot', binding)
      if (typeof data.image !== 'string' || data.image.length > 8 * 1024 * 1024 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(data.image)) throw new Error('IM_GATEWAY_AI_CAPTURE_FAILED')
      return data.image
    },
    subscribe: (_binding, receive) => {
      // The renderer owns the live TUI screen. Polling invalidates only its
      // selected projection; the relay coalesces unchanged screens and throttles cards.
      const timer = setInterval(() => receive('\x1b[H'), 1000)
      timer.unref?.()
      return () => clearInterval(timer)
    }
  }
}

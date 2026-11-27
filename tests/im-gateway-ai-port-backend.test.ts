import { describe, expect, it, vi } from 'vitest'
import { createGatewayAiPort } from '../src/main/backend/imGateway/gatewayAiPort'
import type { ControlResponse } from '../src/shared/contracts/control'
const binding = { sessionId: 'work', panelId: 'panel', ai: { id: 'ai', runtimeId: 'runtime' } }
const session = { id: 'ai', runtimeId: 'runtime', title: 'AI', target: { sessionId: 'work', panelId: 'panel' } }

describe('IM AI terminal port', () => {
  it('preserves both identities in writes and reads', async () => {
    const invoke = vi.fn(async (): Promise<ControlResponse> => ({ ok: true, data: { session, text: 'screen' } }))
    const port = createGatewayAiPort(invoke)
    await port.write(binding, '\r')
    expect(invoke).toHaveBeenCalledWith('im.ai.write', { ...binding, text: '\r' })
    expect(await port.read(binding)).toBe('screen')
  })
  it.each([{ ...session, runtimeId: 'other' }, { ...session, target: { sessionId: 'other', panelId: 'panel' } }])('rejects a mismatched screen response', async changed => {
    const port = createGatewayAiPort(async () => ({ ok: true, data: { session: changed, text: 'private' } }))
    await expect(port.read(binding)).rejects.toThrow('AI_CHANGED')
  })
  it('does not create after cancellation and rejects a late creation after permission changes', async () => {
    let active = false
    const invoke = vi.fn(async () => { active = false; return { ok: true as const, data: { session } } })
    const port = createGatewayAiPort(invoke)
    await expect(port.create(binding, () => active)).rejects.toThrow('STOPPED')
    expect(invoke).not.toHaveBeenCalled()
    active = true
    await expect(port.create(binding, () => active)).rejects.toThrow('CREATE_FAILED')
  })
  it('validates screen images and filters malformed session descriptors', async () => {
    const port = createGatewayAiPort(async () => ({ ok: true, data: { session, image: 'data:text/html;base64,abcd', sessions: [session, {}, { ...session, runtimeId: '' }] } }))
    expect(await port.list()).toEqual([session])
    await expect(port.screenshot(binding)).rejects.toThrow('CAPTURE_FAILED')
  })
  it('stops its output invalidation timer when detached', async () => {
    vi.useFakeTimers()
    try {
      const receive = vi.fn()
      const stop = createGatewayAiPort(async () => ({ ok: true })).subscribe(binding, receive)
      await vi.advanceTimersByTimeAsync(2000)
      expect(receive).toHaveBeenCalledTimes(2)
      stop(); await vi.advanceTimersByTimeAsync(2000)
      expect(receive).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })
})

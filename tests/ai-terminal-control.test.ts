import { describe, expect, it, vi } from 'vitest'
import { createAiTerminalControlHandler } from '../src/renderer/src/services/ai/aiTerminalControl'
import { dispatchAiTerminalControl, registerAiTerminalControl } from '../src/renderer/src/services/ai/aiTerminalControlRegistry'
import type { AiTerminalControlSession } from '../src/shared/contracts/aiTerminalControl'

const setup = () => {
  const sessions: AiTerminalControlSession[] = [{ id: 'c1', runtimeId: 'r1', title: 'One', target: { sessionId: 't1', panelId: 'p1' } }]
  const source = { list: () => sessions, create: vi.fn(async () => sessions[0]), write: vi.fn(async () => {}), read: vi.fn(async () => 'visible AI screen'), screenshot: vi.fn(async () => 'image') }
  return { sessions, source, handle: createAiTerminalControlHandler(source), binding: { sessionId: 't1', panelId: 'p1', ai: { id: 'c1', runtimeId: 'r1' } } }
}

describe('embedded AI terminal control boundary', () => {
  it('routes text and native keys only to the exact existing AI terminal', async () => {
    const { source, handle, binding } = setup()
    expect((await handle('im.ai.write', { ...binding, text: '\x1b[A' })).ok).toBe(true)
    expect(source.write).toHaveBeenCalledOnce()
    expect(source.write).toHaveBeenCalledWith('c1', '\x1b[A')
    expect(await handle('im.ai.read', binding)).toMatchObject({ ok: true, data: { text: 'visible AI screen' } })
  })
  it.each([{ sessionId: 'wrong' }, { panelId: 'wrong' }, { ai: { id: 'c1', runtimeId: 'restarted' } }, { ai: { id: 'other', runtimeId: 'r1' } }])('rejects mismatched identities before any input: %s', async patch => {
    const { source, handle, binding } = setup()
    expect((await handle('im.ai.write', { ...binding, ...patch, text: 'hello' })).ok).toBe(false)
    expect(source.write).not.toHaveBeenCalled()
  })
  it('discards a screen from a session that retargets during an asynchronous read', async () => {
    const { source, sessions, handle, binding } = setup()
    source.read.mockImplementation(async () => { sessions[0].target.sessionId = 'other'; return 'private screen' })
    const response = await handle('im.ai.read', binding)
    expect(response.ok).toBe(false)
    expect(JSON.stringify(response)).not.toContain('private screen')
  })
  it('rejects creation without a specific work terminal and verifies the created pair', async () => {
    const { source, handle } = setup()
    expect((await handle('im.ai.create', {})).ok).toBe(false)
    expect(source.create).not.toHaveBeenCalled()
    expect((await handle('im.ai.create', { sessionId: 'other', panelId: 'other' })).ok).toBe(false)
    expect((await handle('im.ai.create', { sessionId: 't1', panelId: 'p1' })).ok).toBe(true)
  })
  it('reports input failures without exposing the submitted text or treating them as success', async () => {
    const { source, handle, binding } = setup()
    source.write.mockRejectedValue(new Error('secret text'))
    const response = await handle('im.ai.write', { ...binding, text: 'secret text' })
    expect(response.ok).toBe(false); expect(JSON.stringify(response)).not.toContain('secret text')
  })
  it('cleans up only the registry owner that is being disposed', async () => {
    const first = registerAiTerminalControl(async () => ({ ok: true, data: { owner: 'old' } }))
    const second = registerAiTerminalControl(async () => ({ ok: true, data: { owner: 'new' } }))
    first()
    expect(await dispatchAiTerminalControl('im.ai.list', {})).toMatchObject({ data: { owner: 'new' } })
    second()
    expect((await dispatchAiTerminalControl('im.ai.list', {})).ok).toBe(false)
  })
})

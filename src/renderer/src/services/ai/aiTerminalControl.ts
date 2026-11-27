import type { AiTerminalControlSession } from '@shared/contracts/aiTerminalControl'
import type { ControlResponse } from '@shared/contracts/control'

export const createAiTerminalControlHandler = (source: {
  list: () => AiTerminalControlSession[]
  create: (target: { sessionId: string; panelId: string }) => Promise<AiTerminalControlSession>
  write: (id: string, text: string) => Promise<void>
  read: (id: string) => Promise<string>
  screenshot: (id: string) => Promise<string>
}) => async (method: string, params: Record<string, unknown>): Promise<ControlResponse> => {
  const fail = () => ({ ok: false as const, errorCode: 'AI_TERMINAL_UNAVAILABLE', errorMessage: 'The requested AI terminal or its bound target is no longer available.' })
  try {
    if (method === 'im.ai.list') return { ok: true, data: { sessions: source.list() } }
    if (method === 'im.ai.create') {
      if (typeof params.sessionId !== 'string' || !params.sessionId || typeof params.panelId !== 'string' || !params.panelId) return fail()
      const session = await source.create({ sessionId: params.sessionId, panelId: params.panelId })
      if (session.target.sessionId !== params.sessionId || session.target.panelId !== params.panelId) return fail()
      return { ok: true, data: { session } }
    }
    const ai = params.ai as { id?: string; runtimeId?: string } | undefined
    const resolve = () => source.list().find(item => item.id === ai?.id && item.runtimeId === ai?.runtimeId && item.target.sessionId === params.sessionId && item.target.panelId === params.panelId)
    const session = resolve()
    if (!session) return fail()
    let data: Record<string, unknown>
    if (method === 'im.ai.write' && typeof params.text === 'string') {
      await source.write(session.id, params.text)
      data = {}
    } else if (method === 'im.ai.read') data = { text: await source.read(session.id) }
    else if (method === 'im.ai.screenshot') data = { image: await source.screenshot(session.id) }
    else return fail()
    return resolve() ? { ok: true, data: { ...data, session } } : fail()
  } catch { return fail() }
}

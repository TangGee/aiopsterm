import type { ControlResponse } from '@shared/contracts/control'

type Handler = (method: string, params: Record<string, unknown>) => Promise<ControlResponse>
let registered: Handler | undefined

export const registerAiTerminalControl = (handler: Handler) => {
  registered = handler
  return () => { if (registered === handler) registered = undefined }
}

export const dispatchAiTerminalControl = (method: string, params: Record<string, unknown>) => {
  if (!registered) return Promise.resolve<ControlResponse>({ ok: false, errorCode: 'AI_TERMINAL_UNAVAILABLE', errorMessage: 'The embedded AI panel is not available.' })
  return registered(method, params)
}

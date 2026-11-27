export type AiTerminalControlSession = {
  id: string
  runtimeId: string
  title: string
  target: { sessionId: string; panelId: string }
}

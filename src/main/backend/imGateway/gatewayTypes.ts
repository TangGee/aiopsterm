import type { AiTerminalControlSession } from '@shared/contracts/aiTerminalControl'
import type { ControlTerminalSummary } from '@shared/contracts/control'
import type { ImGatewayConnectionState } from '@shared/contracts/imGateway'
import type { TerminalAuthRequest } from '../terminal/terminalAuthRequests'

export type GatewayMessage = {
  provider: string
  accountId: string
  tenantId: string
  conversationId: string
  senderId: string
  messageId: string
  conversationType: 'direct' | 'group'
  createdAt: number
  text: string
  actionToken?: string
  replyToMessageId?: string
}
export type GatewayPolicy = {
  allowedUserIds: string[]
  allowedGroupIds: string[]
  allowedAssetIds: string[]
  allowLocalTerminal: boolean
}
export type GatewayCard = { title: string; text: string; buttons: { label: string; token: string; kind?: 'option' }[] }
export type GatewayImage = { image: string; valid?: () => Promise<boolean> }
export type GatewayReply = string | GatewayCard | GatewayImage
export type GatewayHost = { id: string; name: string; host: string }
export type GatewayBinding = { sessionId: string; panelId: string; ai?: { id: string; runtimeId: string }; surface?: 'terminal' | 'ai' }
export type GatewayAiSession = AiTerminalControlSession
export type GatewayAiPort = {
  list: () => Promise<GatewayAiSession[]>
  create: (target: GatewayBinding, active: () => boolean) => Promise<GatewayAiSession>
  write: (binding: GatewayBinding, text: string) => Promise<void>
  read: (binding: GatewayBinding) => Promise<string>
  screenshot: (binding: GatewayBinding) => Promise<string>
  subscribe: (binding: GatewayBinding, receive: (data: string) => void) => () => void
}
export type GatewayAuditFields = {
  reason?: string
  sourceMessageId?: string
  choiceId?: string
  labelHash?: string
  titleHash?: string
  selectedSessionId?: string
  sessionId?: string
  panelId?: string
  previousSessionId?: string
  previousPanelId?: string
}
export type GatewayAudit = (event: string, message: GatewayMessage, action?: string, fields?: GatewayAuditFields) => void
export type GatewayScreenSender = (message: GatewayMessage, text: string, previousMessageId?: string, valid?: () => Promise<boolean>) => Promise<string>
export type GatewayTerminalPort = {
  ai?: GatewayAiPort
  acquireInput?: (binding: GatewayBinding) => (() => void)
  auth?: {
    current: (sessionId: string) => TerminalAuthRequest | undefined
    submit: (sessionId: string, nonce: string, responses: string[]) => boolean
    cancel: (sessionId: string, nonce: string) => boolean
  }
  list: () => Promise<ControlTerminalSummary[]>
  hosts?: () => Promise<GatewayHost[]>
  create?: (assetId?: string, active?: () => boolean) => Promise<ControlTerminalSummary>
  subscribe?: (binding: GatewayBinding, receive: (data: string) => void) => () => void
  write: (binding: GatewayBinding, text: string) => Promise<void>
  screenshot?: (binding: GatewayBinding) => Promise<string>
  read: (binding: GatewayBinding) => Promise<string>
}
export type GatewayAdapter = {
  screenQuietMs?: number
  choicePageSize?: number
  start: (receive: (message: GatewayMessage) => Promise<void>) => Promise<void>
  stop: () => void
  send?: (message: GatewayMessage, text: string) => Promise<void>
  sendScreen?: GatewayScreenSender
  reply: (message: GatewayMessage, text: GatewayReply) => Promise<void>
}
export type GatewayDiagnostic = (event: string, fields: Record<string, string | number | boolean>) => void
export type GatewayAdapterFactory = (context: {
  accountId: string
  appKey?: string
  apiDomain?: string
  secret: string
  diagnostic?: GatewayDiagnostic
  connection: (state: ImGatewayConnectionState, error?: string) => void
}) => GatewayAdapter | Promise<GatewayAdapter>

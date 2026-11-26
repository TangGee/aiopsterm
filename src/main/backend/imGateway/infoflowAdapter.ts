import { infoflowApiOrigin } from '@shared/imGatewayInfoflow'
import { Client, type EventCallback } from '@core-workspace/infoflow-sdk-nodejs'
import { createHash } from 'node:crypto'
import { InfoflowDiagnosticLogger, infoflowFailureFields } from './infoflowDiagnostics'
import { createInfoflowSocket } from './infoflowSocket'
import { createInfoflowScreenSender } from './infoflowScreen'
import { createInfoflowChoices, isInfoflowChoiceEvent } from './infoflowChoices'
import type { GatewayAdapter, GatewayAdapterFactory, GatewayCard, GatewayMessage } from './gatewayTypes'
import { AdapterQueue, gatewayId, pngBytes, textChunks } from './adapterUtils'

const timestamp = (value: unknown): number => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number < 1e12 ? number * 1000 : number : 0
}

export const normalizeInfoflowMessage = (event: Parameters<EventCallback>[0], accountId: string, ignored: (reason: string) => void = () => {}): GatewayMessage | undefined => {
  const reject = (reason: string): undefined => { ignored(reason); return undefined }
  const data = event?.data
  if (!data || !('msgType' in data) || !['text', 'mixed'].includes(data.msgType)) return reject('unsupported_message_type')
  const raw = data.raw
  if (!raw || typeof raw !== 'object') return reject('missing_raw_event')
  const direct = data.chatType === 'private'
  if (!direct && data.chatType !== 'group') return reject('unsupported_chat_type')
  if (raw.agentid !== undefined && gatewayId(raw.agentid) !== accountId || raw.AgentID !== undefined && gatewayId(raw.AgentID) !== accountId) return reject('agent_mismatch')
  let senderId: string; let conversationId: string; let messageId: string; let createdAt: number; let text: string
  if (direct) {
    if (data.msgType !== 'text') return reject('unsupported_private_type')
    senderId = gatewayId(raw.FromUserId ?? raw.fromUserId)
    // Private send APIs require the sender account, never the display name.
    conversationId = senderId
    messageId = gatewayId(raw.MsgId ?? raw.msgId)
    createdAt = timestamp(raw.CreateTime ?? raw.createTime)
    text = raw.Content ?? raw.content
    // The documented private text payload may omit MsgId. Prefer its real ID;
    // otherwise conservatively deduplicate identical sender/time/content tuples.
    if (raw.MsgId === undefined && raw.msgId === undefined && typeof text === 'string') {
      messageId = 'hash:' + createHash('sha256').update(JSON.stringify([accountId, senderId, conversationId, createdAt, text])).digest('hex')
    }
  } else {
    if ((raw.eventtype ?? raw.eventType) !== 'MESSAGE_RECEIVE') return reject('unsupported_group_event')
    const header = raw.message?.header; const body = raw.message?.body
    if (!header || !Array.isArray(body) || body.length > 100 || header.role === 'robot') return reject('invalid_group_envelope_or_robot')
    // Only explicit mentions of this robot may control a group-bound terminal.
    if (!body.some(item => item?.type === 'AT' && gatewayId(item.robotid) === accountId)) return reject('bot_not_mentioned')
    if (body.some(item => !item || !['TEXT', 'AT'].includes(item.type) || item.type === 'TEXT' && typeof item.content !== 'string')) return reject('unsupported_group_body')
    senderId = gatewayId(header.fromuserid ?? header.fromUserId)
    conversationId = gatewayId(raw.groupid ?? raw.groupId)
    if (!/^\d+$/.test(conversationId) || !Number.isSafeInteger(Number(conversationId))) return reject('invalid_group_id')
    messageId = gatewayId(header.messageid)
    createdAt = timestamp(header.servertime ?? raw.time)
    text = body.filter(item => item.type === 'TEXT').map(item => item.content).join('').trim()
  }
  if (!senderId) return reject('missing_sender_id')
  if (!conversationId) return reject('missing_recipient_id')
  if (!messageId) return reject('missing_message_id')
  if (!createdAt) return reject('invalid_timestamp')
  if (typeof text !== 'string') return reject('missing_text')
  const selection = /^\/select ([a-f0-9]{36})$/.exec(text.trim())
  return { provider: 'infoflow', accountId, tenantId: gatewayId(raw.corpid ?? raw.CorpId) || accountId, senderId, conversationId, conversationType: direct ? 'direct' : 'group', messageId: `${direct ? 'private' : 'group'}:${conversationId}:${messageId}`, createdAt, text, ...(selection ? { actionToken: selection[1] } : {}) }
}

export const createInfoflowAdapter: GatewayAdapterFactory = context => {
  const queue = new AdapterQueue(500)
  const logger = new InfoflowDiagnosticLogger(context.diagnostic)
  const apiOrigin = infoflowApiOrigin(context.apiDomain)
  const client = new Client({ appId: context.appKey || '', appSecret: context.secret, agentId: context.accountId, baseUrl: `${apiOrigin}/api/v1`, timeout: 15000, logger })
  const ws = createInfoflowSocket({ appId: context.appKey || '', appSecret: context.secret, logger, baseUrl: apiOrigin, endpointTimeout: 15000, wsGateway: 'infoflow-open-gateway.baidu.com' }, queue.abort.signal)
  const choices = createInfoflowChoices({ queue, accountId: context.accountId, apiDomain: context.apiDomain, diagnostic: context.diagnostic, token: () => client.getTokenManager().getAccessToken() })
  let diagnostics: ReturnType<typeof setInterval> | undefined
  let heartbeats = 0
  let lastHeartbeatAt = 0
  let eventsReceived = 0
  const reportTransport = () => {
    if (!queue.stopped) context.diagnostic?.('transport_summary', { state: ws.getState(), ...logger.snapshot(), heartbeats, lastHeartbeatAt, eventsReceived })
  }
  let reconnect: ReturnType<typeof setInterval> | undefined
  const send = async (message: GatewayMessage, text: string) => {
    for (const chunk of textChunks(text, 1800)) await queue.run(async () => {
      try {
        if (message.conversationType === 'direct') await client.im.message.sendToUser(message.conversationId, chunk)
        else await client.im.message.sendToGroup(message.conversationId, chunk)
      } catch (error) {
        context.diagnostic?.('send_failed', { stage: 'send', ...infoflowFailureFields(error) })
        throw new Error('IM_GATEWAY_INFOFLOW_SEND_FAILED')
      }
    }, message.conversationType === 'group' ? 3100 : 500)
  }
  const replyChoices = async (message: GatewayMessage, value: GatewayCard | string) => {
    try { await choices.reply(message, value) }
    catch (error) {
      if (!queue.stopped) {
        const notice = message.replyToMessageId
          ? '卡片更新失败，操作可能已执行。请用 /binding 查看绑定，或在桌面确认后再操作。排障请查看 im.gateway 日志。'
          : '终端选择卡片发送失败，请查看 im.gateway 日志，确认卡片接口权限和网络后再发送 /sessions。'
        await send(message, notice).catch(() => {})
      }
      throw error
    }
  }
  const adapter: GatewayAdapter = {
    choicePageSize: 3,
    sendScreen: createInfoflowScreenSender({ queue, accountId: context.accountId, apiDomain: context.apiDomain, diagnostic: context.diagnostic, token: () => client.getTokenManager().getAccessToken() }),
    async start(receive) {
      context.diagnostic?.('transport', { apiOrigin, wsGateway: 'infoflow-open-gateway.baidu.com' })
      context.connection('connecting')
      ws.on('connected', () => { if (queue.stopped) ws.disconnect(); else { context.connection('connected'); reportTransport() } })
      ws.on('disconnected', () => { if (!queue.stopped) context.connection('reconnecting') })
      ws.on('heartbeat', () => { if (!queue.stopped) { heartbeats += 1; lastHeartbeatAt = Date.now() } })
      ws.on('error', () => { if (!queue.stopped) context.connection('error', 'IM_GATEWAY_INFOFLOW_CONNECTION_FAILED') })
      const handle = async (event: Parameters<EventCallback>[0]) => {
        if (queue.stopped) return
        if (!event?.data || typeof event.data !== 'object') return
        const raw = isInfoflowChoiceEvent(event.data) ? event.data : 'raw' in event.data ? event.data.raw : 'payload' in event.data ? event.data.payload : undefined
        if (isInfoflowChoiceEvent(raw)) {
          eventsReceived += 1
          try { await choices.receiveFromSocket(raw, receive) }
          catch { if (!queue.stopped) context.connection('error', 'IM_GATEWAY_INFOFLOW_RECEIVE_FAILED') }
          return
        }
        if (!('chatType' in event.data)) return
        const chatType = event.data.chatType === 'private' ? 'private' : event.data.chatType === 'group' ? 'group' : 'unknown'
        eventsReceived += 1
        context.diagnostic?.('received', { chatType })
        const message = normalizeInfoflowMessage(event, context.accountId, reason => context.diagnostic?.('normalize_ignored', { chatType, reason }))
        if (message) {
          try { await receive(message) }
          catch { if (!queue.stopped) context.connection('error', 'IM_GATEWAY_INFOFLOW_RECEIVE_FAILED') }
        }
      }
      // A single wildcard handler also exposes unsupported events without duplicate delivery.
      ws.on('*', handle)
      diagnostics = setInterval(reportTransport, 30000)
      diagnostics.unref?.()
      try {
        await ws.connect()
        if (queue.stopped) return
        // SDK endpoint failures during reconnect do not schedule another attempt.
        reconnect = setInterval(() => {
          if (queue.stopped || ws.getState() !== 'disconnected') return
          context.connection('reconnecting')
          void ws.connect().catch(() => { if (!queue.stopped) context.connection('reconnecting', 'IM_GATEWAY_INFOFLOW_CONNECTION_FAILED') })
        }, 5000)
        reconnect.unref?.()
      } catch { if (diagnostics) clearInterval(diagnostics); throw new Error('IM_GATEWAY_INFOFLOW_CONNECTION_FAILED') }
    },
    stop() { queue.stop(); if (diagnostics) clearInterval(diagnostics); if (reconnect) clearInterval(reconnect); ws.disconnect() },
    send,
    async reply(message, value) {
      if (typeof value === 'string') return message.replyToMessageId ? replyChoices(message, value) : send(message, value)
      if ('image' in value) {
        try {
          await queue.run(async () => {
            if (value.valid && !await value.valid()) return
            const content = pngBytes(value.image, 1024 * 1024 - 1).toString('base64')
            if (queue.stopped || value.valid && !await value.valid()) return
            if (message.conversationType === 'direct') await client.im.message.sendToUser(message.conversationId, { content }, 'image')
            else await client.im.message.sendToGroup(message.conversationId, content, 'IMAGE')
          }, message.conversationType === 'group' ? 3100 : 500)
        } catch {
          if (!queue.stopped && (!value.valid || await value.valid())) await send(message, '截图发送失败。请检查图片权限、网络及图片大小（小于 1 MB），或使用 /read。')
        }
        return
      }
      await replyChoices(message, value)
    }
  }
  return adapter
}

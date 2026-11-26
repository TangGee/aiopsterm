import { infoflowApiOrigin } from '@shared/imGatewayInfoflow'
import { randomUUID } from 'node:crypto'
import { infoflowFailureFields } from './infoflowDiagnostics'
import { AdapterQueue } from './adapterUtils'
import type { GatewayDiagnostic, GatewayMessage, GatewayScreenSender } from './gatewayTypes'

const renderPath = '/api/v1/robot/card/bubble-workflow-card/render'
export const infoflowRenderUrl = infoflowApiOrigin() + renderPath
const callerName = 'aiopsterm_terminal_output'
const ownerKey = (message: GatewayMessage) => JSON.stringify([message.accountId, message.tenantId, message.conversationType, message.conversationId, message.senderId])
type Attempt = { id: string; state: 'pending' | 'succeeded' | 'failed'; created?: boolean; revision?: number }
type Card = { owner: string; attempts: Attempt[] }

export const createInfoflowScreenSender = (options: {
  queue: AdapterQueue
  accountId: string
  apiDomain?: string
  diagnostic?: GatewayDiagnostic
  token: () => Promise<string>
  request?: typeof fetch
}): GatewayScreenSender => {
  const renderUrl = infoflowApiOrigin(options.apiDomain) + renderPath
  const cards = new Map<string, Card>()
  options.queue.abort.signal.addEventListener('abort', () => cards.clear(), { once: true })
  const request = options.request || fetch
  return async (message, text, previousId, valid) => options.queue.run(async () => {
    const current = async () => !options.queue.stopped && (!valid || await valid())
    if (!await current()) throw new Error('IM_GATEWAY_INFOFLOW_CARD_CANCELLED')
    if (message.accountId !== options.accountId) throw new Error('IM_GATEWAY_INFOFLOW_CARD_TARGET_INVALID')
    const owner = ownerKey(message)
    const cardId = previousId || `aiopsterm-screen-${randomUUID()}`
    let card = cards.get(cardId)
    if (previousId && (!card || card.owner !== owner)) throw new Error('IM_GATEWAY_INFOFLOW_CARD_TARGET_INVALID')
    if (!card) {
      while (cards.size >= 256) cards.delete(cards.keys().next().value!)
      card = { owner, attempts: [] }
      cards.set(cardId, card)
    }
    const attempt: Attempt = { id: randomUUID(), state: 'pending' }
    card.attempts.push(attempt)
    if (card.attempts.length > 64) card.attempts.shift()
    let stage = 'auth'
    try {
      const token = await options.token()
      if (!await current()) throw new Error('IM_GATEWAY_INFOFLOW_CARD_CANCELLED')
      const fence = '`'.repeat(Math.max(3, ...Array.from(text.matchAll(/`+/g), match => match[0].length + 1)))
      const receiver = { type: message.conversationType === 'group' ? 'group' : 'user', id: message.conversationId }
      stage = 'card_render'
      const response = await request(renderUrl, {
        method: 'POST', redirect: 'error',
        headers: { Authorization: `Bearer-${token}`, 'Content-Type': 'application/json; charset=utf-8' },
        signal: AbortSignal.any([options.queue.abort.signal, AbortSignal.timeout(15000)]),
        body: JSON.stringify({
          card_id: cardId, card_type: 'general_form', card_instance_id: attempt.id,
          refresh_default_intermediate_state: false,
          receiver, caller: { caller_name: callerName, request_id: attempt.id },
          question: '终端输出',
          card: { components: [{ component_id: 'terminal_screen', type: 'text', text: `${fence}\n${text}\n${fence}` }], buttons: [] }
        })
      })
      if (!response.ok) {
        options.diagnostic?.('card_request_failed', { stage, httpStatus: response.status })
        throw new Error('IM_GATEWAY_INFOFLOW_CARD_FAILED')
      }
      const result = await response.json()
      const data = result?.data
      if (result?.errcode !== 0 || data?.ok !== true || data?.recognized !== true || data?.updated !== true ||
        typeof data.created !== 'boolean' || data.card_info?.card_id !== cardId ||
        data.receiver?.type !== receiver.type || data.receiver?.id !== receiver.id || data.caller?.caller_name !== callerName) {
        options.diagnostic?.('card_response_failed', { stage, reason: 'response_contract_rejected', ...infoflowFailureFields({ errcode: result?.errcode }) })
        throw new Error('IM_GATEWAY_INFOFLOW_CARD_FAILED')
      }
      attempt.state = 'succeeded'
      attempt.created = data.created
      if (Number.isSafeInteger(data.card_info.revision)) attempt.revision = data.card_info.revision
      return cardId
    } catch (error) {
      options.diagnostic?.('card_failed', { stage, ...infoflowFailureFields(error) })
      attempt.state = 'failed'
      // Neither instance nor trace IDs provide idempotency. Never retry or send a fallback card.
      throw new Error('IM_GATEWAY_INFOFLOW_CARD_FAILED')
    }
  }, message.conversationType === 'group' ? 3100 : 500)
}

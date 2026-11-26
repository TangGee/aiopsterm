import { infoflowApiOrigin } from '@shared/imGatewayInfoflow'
import { randomUUID } from 'node:crypto'
import { infoflowFailureFields } from './infoflowDiagnostics'
import { renderInfoflowCard } from './infoflowCardRender'
import { AdapterQueue } from './adapterUtils'
import type { GatewayDiagnostic, GatewayMessage, GatewayScreenSender } from './gatewayTypes'

const renderPath = '/api/v1/robot/card/bubble-workflow-card/render'
export const infoflowRenderUrl = infoflowApiOrigin() + renderPath
const callerName = 'aiopsterm_terminal_output'
// Render literal terminal text without a fenced or indented Markdown code block.
export const infoflowScreenText = (text: string): string => text.split('\n').map(line => line
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/[\\`*_{}[\]()#+.!|~=:-]/g, '\\$&')
  .replace(/^(?: |\t)+/, indent => '&nbsp;'.repeat(indent.replace(/\t/g, '    ').length))
).join('  \n')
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
  const cards = new Map<string, Card>()
  options.queue.abort.signal.addEventListener('abort', () => cards.clear(), { once: true })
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
      const receiver = { type: message.conversationType === 'group' ? 'group' as const : 'user' as const, id: message.conversationId }
      stage = 'card_render'
      const result = await renderInfoflowCard({
        card_id: cardId, card_type: 'general_form', card_instance_id: attempt.id,
        refresh_default_intermediate_state: false,
        receiver, caller: { caller_name: callerName, request_id: attempt.id },
        card: { components: [{ component_id: 'terminal_screen', type: 'text', text: infoflowScreenText(text) }], buttons: [] }
      }, { ...options, token, signal: options.queue.abort.signal })
      attempt.state = 'succeeded'
      attempt.created = result.created
      attempt.revision = result.revision
      return cardId
    } catch (error) {
      options.diagnostic?.('card_failed', { stage, ...infoflowFailureFields(error) })
      attempt.state = 'failed'
      // Neither instance nor trace IDs provide idempotency. Never retry or send a fallback card.
      throw new Error('IM_GATEWAY_INFOFLOW_CARD_FAILED')
    }
  }, message.conversationType === 'group' ? 3100 : 500)
}

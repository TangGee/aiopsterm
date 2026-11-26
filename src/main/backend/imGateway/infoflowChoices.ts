import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { gatewayId, type AdapterQueue } from './adapterUtils'
import { renderInfoflowCard, type InfoflowCardComponent } from './infoflowCardRender'
import { infoflowFailureFields } from './infoflowDiagnostics'
import type { GatewayCard, GatewayDiagnostic, GatewayMessage } from './gatewayTypes'

const callerName = 'aiopsterm_terminal_choices'
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const owner = (message: GatewayMessage) => JSON.stringify([message.provider, message.accountId, message.tenantId, message.conversationType, message.conversationId, message.senderId])
type Attempt = { id: string; state: 'pending' | 'succeeded' | 'failed'; created?: boolean; revision?: number }
type ChoiceCard = { id: string; message: GatewayMessage; attempts: Attempt[]; current: string; tokens: Set<string>; options: { label: string; token: string }[]; confirm?: string; claimed?: string }

export const isInfoflowChoiceEvent = (value: unknown) => {
  const raw = record(value)
  return raw.EventType === 'TRIGGER' || raw.taskContext !== undefined
}

export const createInfoflowChoices = (options: {
  queue: AdapterQueue; accountId: string; apiDomain?: string; diagnostic?: GatewayDiagnostic
  token: () => Promise<string>; request?: typeof fetch
}) => {
  const cards = new Map<string, ChoiceCard>()
  options.queue.abort.signal.addEventListener('abort', () => cards.clear(), { once: true })
  const ignored = (reason: string) => options.diagnostic?.('card_callback_ignored', { reason })
  return {
    async reply(message: GatewayMessage, value: GatewayCard | string): Promise<void> {
      await options.queue.run(async () => {
        if (message.accountId !== options.accountId) throw new Error('IM_GATEWAY_INFOFLOW_CARD_TARGET_INVALID')
        const previous = message.replyToMessageId ? cards.get(message.replyToMessageId) : undefined
        if (message.replyToMessageId && (!previous || owner(previous.message) !== owner(message))) throw new Error('IM_GATEWAY_INFOFLOW_CARD_TARGET_INVALID')
        const buttons = typeof value === 'string' ? [] : value.buttons
        const selections = buttons.filter(button => button.kind === 'option').map((button, index) => ({ label: `${index + 1}. ${button.label}`, token: button.token }))
        const actions = buttons.filter(button => button.kind !== 'option')
        const confirm = selections.length ? randomBytes(18).toString('hex') : undefined
        if (selections.length > 8 || actions.length + Number(Boolean(confirm)) > 6 || buttons.some(button => !/^[a-f0-9]{36}$/.test(button.token)) || new Set(buttons.map(button => button.token)).size !== buttons.length) throw new Error('IM_GATEWAY_INFOFLOW_CARD_BUTTONS_INVALID')
        const card: ChoiceCard = previous || { id: `aiopsterm-choice-${randomUUID()}`, message: { ...message }, attempts: [], current: '', tokens: new Set(), options: [] }
        if (!previous) {
          while (cards.size >= 256) cards.delete(cards.keys().next().value!)
          cards.set(card.id, card)
        }
        const attempt: Attempt = { id: randomUUID(), state: 'pending' }
        card.attempts.push(attempt)
        if (card.attempts.length > 64) card.attempts.shift()
        let stage = 'auth'
        try {
          const token = await options.token()
          if (options.queue.stopped) throw new Error('IM_GATEWAY_STOPPED')
          stage = 'card_render'
          const components: InfoflowCardComponent[] = [{ component_id: 'selection_status', type: 'text', text: typeof value === 'string' ? value : value.text }]
          if (selections.length) components.push({ component_id: 'terminal_choice', type: 'single-select', description: '选中一项后，点击确认选择。', options: selections.map(item => ({ value: item.label })) })
          const renderedButtons = actions.map(button => ({ event_key: button.token, text: button.label }))
          if (confirm) renderedButtons.unshift({ event_key: confirm, text: '确认选择' })
          const result = await renderInfoflowCard({
            card_id: card.id, card_type: 'general_form', card_instance_id: attempt.id,
            refresh_default_intermediate_state: false,
            receiver: { type: message.conversationType === 'group' ? 'group' : 'user', id: message.conversationId },
            caller: { caller_name: callerName, request_id: attempt.id },
            question: typeof value === 'string' ? '终端选择结果' : value.title,
            card: { components, buttons: renderedButtons }
          }, { ...options, token, signal: options.queue.abort.signal })
          if (options.queue.stopped) throw new Error('IM_GATEWAY_STOPPED')
          Object.assign(attempt, result, { state: 'succeeded' })
          card.current = attempt.id
          card.tokens = new Set(actions.map(button => button.token))
          card.options = selections
          card.confirm = confirm
          card.claimed = undefined
          options.diagnostic?.('choice_card_rendered', { created: result.created, buttons: renderedButtons.length, options: selections.length })
        } catch (error) {
          attempt.state = 'failed'
          options.diagnostic?.('card_failed', { stage, ...infoflowFailureFields(error) })
          // A failed render may have changed the remote card. Never retry or send another card.
          throw new Error('IM_GATEWAY_INFOFLOW_CARD_FAILED')
        }
      }, message.conversationType === 'group' ? 3100 : 500)
    },
    // Only call for events delivered by the application's authenticated SDK socket.
    // taskContext.userId is a correlation field, not authentication for a public HTTP endpoint.
    async receiveFromSocket(value: unknown, receive: (message: GatewayMessage) => Promise<void>): Promise<void> {
      if (options.queue.stopped) return
      options.diagnostic?.('card_callback_received', {})
      const raw = record(value); const context = record(raw.taskContext)
      if (raw.EventType !== 'TRIGGER' || raw.MsgType !== 'text' || context.subscriptionType !== 'infoflow.interaction.submit') return ignored('unsupported_callback')
      if (gatewayId(raw.agentId) !== options.accountId) return ignored('agent_mismatch')
      const instance = gatewayId(context.cardInstanceId)
      const card = [...cards.values()].find(item => item.attempts.some(attempt => attempt.id === instance && attempt.state === 'succeeded'))
      if (!card) return ignored('unknown_card_instance')
      const source = card.message
      const caller = record(context.caller); const receiver = record(context.receiver)
      if (gatewayId(context.userId) !== source.senderId ||
        context.cardId !== undefined && context.cardId !== card.id ||
        context.caller !== undefined && (caller.callerName !== callerName || caller.requestId !== undefined && caller.requestId !== instance) ||
        context.receiver !== undefined && (receiver.type !== (source.conversationType === 'group' ? 'group' : 'user') || receiver.id !== source.conversationId) ||
        context.groupId !== undefined && (source.conversationType !== 'group' || gatewayId(context.groupId) !== source.conversationId) ||
        raw.FromUserId !== undefined && gatewayId(raw.FromUserId) !== source.senderId) return ignored('owner_mismatch')
      if (card.current !== instance) return ignored('stale_card_instance')
      const submit = record(context.submit)
      const eventKey = submit.eventKey
      if (typeof eventKey !== 'string') return ignored('unknown_choice')
      let token = eventKey
      if (card.confirm && token === card.confirm) {
        const components = Array.isArray(submit.components) ? submit.components.map(record).filter(item => item.component_id === 'terminal_choice') : []
        if (components.length !== 1 || components[0].type !== 'single-select') return ignored('invalid_selection')
        const selected = components[0]
        const indices = selected.selected_indices
        const display = typeof selected.display === 'string' ? selected.display : Array.isArray(selected.display) && selected.display.length === 1 && typeof selected.display[0] === 'string' ? selected.display[0] : undefined
        let index: number
        if (indices !== undefined) {
          if (!Array.isArray(indices) || indices.length !== 1 || !Number.isSafeInteger(indices[0])) return ignored('invalid_selection')
          index = indices[0]
        } else {
          index = card.options.findIndex(option => option.label === display)
        }
        const option = card.options[index]
        if (!option || selected.display !== undefined && display !== option.label) return ignored('invalid_selection')
        token = option.token
      } else if (!card.tokens.has(token)) return ignored('unknown_choice')
      const messageId = gatewayId(raw.MsgId)
      const time = raw.Time
      if (!messageId || typeof time !== 'number' || !Number.isSafeInteger(time) || time <= 0 ||
        typeof raw.CreateTime !== 'string' || !/^\d{1,12}$/.test(raw.CreateTime) || Number(raw.CreateTime) <= 0 ||
        time < Date.now() - 300000 || time > Date.now() + 60000) return ignored('invalid_callback_time_or_id')
      const receipt = 'infoflow-card:' + createHash('sha256').update(JSON.stringify([messageId, time])).digest('hex')
      if (card.claimed) return ignored(card.claimed === receipt ? 'duplicate' : 'choice_already_submitted')
      card.claimed = receipt
      try {
        // Core persists MsgId + Time before acknowledging, then consumes the one-use choice.
        await receive({ ...source, messageId: receipt, createdAt: time, text: '', actionToken: token, replyToMessageId: card.id })
      } catch (error) {
        if (card.claimed === receipt) card.claimed = undefined
        throw error
      }
    }
  }
}

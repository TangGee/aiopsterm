import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdapterQueue } from '../src/main/backend/imGateway/adapterUtils'
import { createInfoflowChoices } from '../src/main/backend/imGateway/infoflowChoices'
import type { GatewayCard, GatewayMessage } from '../src/main/backend/imGateway/gatewayTypes'

vi.mock('node:timers/promises', () => ({ setTimeout: (ms: number) => new Promise(resolve => setTimeout(resolve, ms)) }))
const source = (): GatewayMessage => ({ provider: 'infoflow', accountId: '99', tenantId: 'tenant', senderId: 'alice', conversationId: 'alice', conversationType: 'direct', messageId: 'source', text: '/sessions', createdAt: Date.now() })
const card: GatewayCard = { title: '选择终端', text: '第 1 页', buttons: [{ label: 'Host', token: 'a'.repeat(36) }] }
let queue: AdapterQueue
let choices: ReturnType<typeof createInfoflowChoices>
let request: ReturnType<typeof vi.fn<typeof fetch>>
let token: ReturnType<typeof vi.fn<() => Promise<string>>>
const diagnostic = vi.fn()
const receive = vi.fn(async (_message: GatewayMessage) => {})
const bodyAt = (index = 0) => JSON.parse(request.mock.calls[index][1]!.body as string)
const callback = (body = bodyAt(), userId = 'alice') => ({
  EventType: 'TRIGGER', agentId: '99', MsgType: 'text', MsgId: 'interaction_1', CreateTime: String(Math.floor(Date.now() / 1000)), Time: Date.now(),
  taskContext: { version: '0.0.1', subscriptionType: 'infoflow.interaction.submit', cardInstanceId: body.card_instance_id,
    userId, cardId: body.card_id, caller: { callerName: body.caller.caller_name, requestId: body.caller.request_id },
    receiver: body.receiver, submit: { eventKey: body.card.buttons[0]?.event_key, components: [] } }
})
const send = async (message = source(), value: GatewayCard | string = card) => {
  const pending = choices.reply(message, value)
  const handled = pending.catch(error => { throw error })
  await vi.advanceTimersByTimeAsync(3100)
  await handled
}
beforeEach(() => {
  vi.useFakeTimers(); diagnostic.mockClear(); receive.mockClear(); receive.mockResolvedValue(undefined)
  queue = new AdapterQueue()
  token = vi.fn(async () => 'at_secret')
  request = vi.fn(async (_url, init) => {
    const body = JSON.parse(init!.body as string)
    return new Response(JSON.stringify({ errcode: 0, data: { ok: true, recognized: true, updated: true, created: true,
      caller: body.caller, receiver: body.receiver, card_info: { card_id: body.card_id, revision: 1 } } }))
  })
  choices = createInfoflowChoices({ queue, accountId: '99', token, request, diagnostic })
})
afterEach(() => { queue.stop(); vi.restoreAllMocks(); vi.useRealTimers() })
describe('Infoflow selection cards', () => {
  it.each(['direct', 'group'] as const)('renders clickable choices and correlates %s callbacks to the original owner', async conversationType => {
    const message = { ...source(), conversationType, conversationId: conversationType === 'group' ? '44' : 'alice' }
    await send(message)
    const body = bodyAt()
    expect(body).toMatchObject({ card_type: 'general_form', refresh_default_intermediate_state: false,
      receiver: { type: conversationType === 'group' ? 'group' : 'user', id: message.conversationId },
      card: { buttons: [{ event_key: card.buttons[0].token, text: 'Host' }] } })
    expect(JSON.stringify(body)).not.toContain('/select')
    const event = callback()
    await choices.receiveFromSocket(event, receive)
    expect(receive).toHaveBeenCalledOnce()
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ senderId: 'alice', conversationId: message.conversationId,
      tenantId: 'tenant', conversationType, actionToken: card.buttons[0].token, text: '', replyToMessageId: body.card_id, createdAt: event.Time }))
    expect(request.mock.calls[0][1]).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer-at_secret' } })
    expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/at_secret|alice|tenant|aaaaa|Host/)
  })
  it('accepts omitted optional fields and ignores unknown diagnostic and form fields', async () => {
    await send()
    const event = callback()
    const { caller, receiver, cardId, ...context } = event.taskContext
    await choices.receiveFromSocket({ ...event, taskContext: { ...context, extra: 'ignored', submit: { ...context.submit, components: [{ component_id: 'command', value: '/run bad' }] } } }, receive)
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ actionToken: card.buttons[0].token, text: '' }))
  })
  it.each([
    ['wrong agent', (event: any) => { event.agentId = '100' }],
    ['wrong user', (event: any) => { event.taskContext.userId = 'bob' }],
    ['wrong card', (event: any) => { event.taskContext.cardId = 'other' }],
    ['wrong instance', (event: any) => { event.taskContext.cardInstanceId = 'other' }],
    ['wrong caller', (event: any) => { event.taskContext.caller.callerName = 'other' }],
    ['wrong request', (event: any) => { event.taskContext.caller.requestId = 'other' }],
    ['wrong receiver', (event: any) => { event.taskContext.receiver.id = 'bob' }],
    ['wrong chat type', (event: any) => { event.taskContext.receiver.type = 'group' }],
    ['wrong group', (event: any) => { event.taskContext.groupId = '44' }],
    ['wrong source user', (event: any) => { event.FromUserId = 'bob' }],
    ['wrong event', (event: any) => { event.EventType = 'OTHER' }],
    ['wrong subscription', (event: any) => { event.taskContext.subscriptionType = 'other' }],
    ['unknown choice', (event: any) => { event.taskContext.submit.eventKey = 'b'.repeat(36) }],
    ['missing submit', (event: any) => { delete event.taskContext.submit }],
    ['missing event id', (event: any) => { delete event.MsgId }],
    ['invalid time', (event: any) => { event.Time = '123' }],
    ['old time', (event: any) => { event.Time -= 300001 }],
    ['future time', (event: any) => { event.Time += 60001 }],
    ['invalid create time', (event: any) => { event.CreateTime = 'bad' }]
  ])('rejects %s without consuming the original choice', async (_name, mutate) => {
    await send()
    const event = callback(); mutate(event)
    await choices.receiveFromSocket(event, receive)
    expect(receive).not.toHaveBeenCalled()
    expect(diagnostic).toHaveBeenCalledWith('card_callback_ignored', expect.objectContaining({ reason: expect.any(String) }))
    await choices.receiveFromSocket(callback(), receive)
    expect(receive).toHaveBeenCalledOnce()
  })
  it('updates the same card with new instances and removes buttons after binding', async () => {
    await send()
    const first = bodyAt(); const event = callback()
    await choices.receiveFromSocket(event, receive)
    const click = receive.mock.calls[0][0]
    await send(click, { ...card, buttons: [{ label: 'Next host', token: 'b'.repeat(36) }] })
    const next = bodyAt(1)
    expect(next.card_id).toBe(first.card_id)
    expect(next.card_instance_id).not.toBe(first.card_instance_id)
    await choices.receiveFromSocket(event, receive)
    expect(receive).toHaveBeenCalledOnce()
    await choices.receiveFromSocket(callback(next), receive)
    expect(receive).toHaveBeenCalledTimes(2)
    await send(receive.mock.calls[1][0], '已绑定 Host')
    expect(bodyAt(2).card_id).toBe(first.card_id)
    expect(bodyAt(2).card.buttons).toEqual([])
    expect(bodyAt(2).card.components[0].text).toBe('已绑定 Host')
  })
  it('accepts one click per instance and derives durable receipt ids from MsgId plus Time', async () => {
    await send()
    const event = callback()
    await choices.receiveFromSocket(event, receive)
    await choices.receiveFromSocket(event, receive)
    await choices.receiveFromSocket({ ...event, MsgId: 'different' }, receive)
    expect(receive).toHaveBeenCalledOnce()
    const first = receive.mock.calls[0][0]
    await send()
    const second = { ...callback(bodyAt(1)), MsgId: event.MsgId, Time: event.Time + 1 }
    await choices.receiveFromSocket(second, receive)
    expect(receive.mock.calls[1][0].messageId).not.toBe(first.messageId)
  })
  it('allows a retry after durable receipt persistence fails', async () => {
    await send()
    receive.mockRejectedValueOnce(new Error('disk'))
    await expect(choices.receiveFromSocket(callback(), receive)).rejects.toThrow('disk')
    await choices.receiveFromSocket(callback(), receive)
    expect(receive).toHaveBeenCalledTimes(2)
  })
  it('does not accept callbacks from failed render attempts or retry unknown remote state', async () => {
    request.mockResolvedValueOnce(new Response(JSON.stringify({ errcode: 40000, errmsg: 'private response' })))
    await expect(choices.reply(source(), card)).rejects.toThrow('CARD_FAILED')
    expect(request).toHaveBeenCalledOnce()
    await choices.receiveFromSocket(callback(), receive)
    expect(receive).not.toHaveBeenCalled()
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private response')
  })
  it('keeps a submitted choice consumed when its result-card update fails', async () => {
    await send()
    const event = callback()
    await choices.receiveFromSocket(event, receive)
    const click = receive.mock.calls[0][0]
    request.mockResolvedValueOnce(new Response(JSON.stringify({ errcode: 40000, errmsg: 'partial update' })))
    const pending = choices.reply(click, '已绑定 Host').catch(error => error)
    await vi.advanceTimersByTimeAsync(500)
    expect(await pending).toBeInstanceOf(Error)
    await choices.receiveFromSocket(event, receive)
    await choices.receiveFromSocket({ ...event, MsgId: 'second-click' }, receive)
    expect(receive).toHaveBeenCalledOnce()
    expect(request).toHaveBeenCalledTimes(2)
    expect(bodyAt(1).card_id).toBe(bodyAt().card_id)
    expect(diagnostic).toHaveBeenCalledWith('card_callback_ignored', { reason: 'choice_already_submitted' })
  })
  it('rejects excess buttons and cross-owner updates before rendering', async () => {
    await expect(choices.reply(source(), { ...card, buttons: Array.from({ length: 7 }, (_, index) => ({ label: String(index), token: String(index).repeat(36) })) })).rejects.toThrow('BUTTONS_INVALID')
    expect(request).not.toHaveBeenCalled()
    await send()
    await expect(choices.reply({ ...source(), senderId: 'bob', replyToMessageId: bodyAt().card_id }, 'result')).rejects.toThrow('TARGET_INVALID')
    expect(request).toHaveBeenCalledOnce()
  })
  it('accepts six distinct buttons and rejects a group callback from another chat', async () => {
    await send({ ...source(), conversationType: 'group', conversationId: '44' }, {
      ...card, buttons: Array.from({ length: 6 }, (_, index) => ({ label: `Host ${index}`, token: String(index).repeat(36) }))
    })
    expect(bodyAt().card.buttons).toHaveLength(6)
    const event = callback()
    await choices.receiveFromSocket({ ...event, taskContext: { ...event.taskContext, groupId: '45' } }, receive)
    expect(receive).not.toHaveBeenCalled()
    await choices.receiveFromSocket({ ...event, taskContext: { ...event.taskContext, groupId: '44' } }, receive)
    expect(receive).toHaveBeenCalledOnce()
  })
  const listCard = (): GatewayCard => ({ ...card, buttons: [
    ...Array.from({ length: 8 }, (_, index) => ({ label: 'Same host name', token: String(index).repeat(36), kind: 'option' as const })),
    { label: '上一页', token: '8'.repeat(36) }, { label: '下一页', token: '9'.repeat(36) }, { label: '新建终端', token: 'b'.repeat(36) }
  ] })
  const selectionCallback = (selected: Record<string, unknown> = { selected_indices: [7] }) => {
    const event = callback()
    return { ...event, taskContext: { ...event.taskContext, submit: { ...event.taskContext.submit,
      components: [{ component_id: 'terminal_choice', type: 'single-select', ...selected }] } } }
  }
  it.each(['indices', 'display', 'both'])('renders eight options with confirmation and maps %s to the saved choice', async format => {
    await send(source(), listCard())
    const body = bodyAt(); const field = body.card.components[1]
    expect(field.type).toBe('single-select')
    expect(field.options).toHaveLength(8)
    expect(new Set(field.options.map((item: any) => item.value)).size).toBe(8)
    expect(body.card.buttons.map((item: any) => item.text)).toEqual(['确认选择', '上一页', '下一页', '新建终端'])
    const selected = { ...(format !== 'display' ? { selected_indices: [7] } : {}), ...(format !== 'indices' ? { display: [field.options[7].value] } : {}) }
    await choices.receiveFromSocket(selectionCallback(selected), receive)
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ actionToken: '7'.repeat(36) }))
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('Same host name')
  })
  it.each([
    {}, { selected_indices: [] }, { selected_indices: [-1] }, { selected_indices: [8] }, { selected_indices: [1.5] },
    { selected_indices: ['1'] }, { selected_indices: [0, 1] }, { selected_indices: [0], display: ['8. Same host name'] },
    { display: ['/run unexpected'] }, { selected_indices: [0], display: [] }, { type: 'input', value: '0' }
  ])('rejects invalid selection %j without consuming the valid confirmation', async submitted => {
    await send(source(), listCard())
    await choices.receiveFromSocket(selectionCallback(submitted), receive)
    expect(receive).not.toHaveBeenCalled()
    expect(diagnostic).toHaveBeenCalledWith('card_callback_ignored', { reason: 'invalid_selection' })
    await choices.receiveFromSocket(selectionCallback(), receive)
    expect(receive).toHaveBeenCalledOnce()
  })
  it('rejects duplicate selection components and does not trust an option token as a button', async () => {
    await send(source(), listCard())
    const event = selectionCallback()
    event.taskContext.submit.components.push({ ...event.taskContext.submit.components[0] })
    await choices.receiveFromSocket(event, receive)
    event.taskContext.submit.eventKey = '7'.repeat(36)
    await choices.receiveFromSocket(event, receive)
    expect(receive).not.toHaveBeenCalled()
  })
  it('allows navigation without selection and clears the selector after the result', async () => {
    await send(source(), listCard())
    const event = callback()
    event.taskContext.submit.eventKey = bodyAt().card.buttons[2].event_key
    await choices.receiveFromSocket(event, receive)
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ actionToken: '9'.repeat(36) }))
    await send(receive.mock.calls[0][0], '已绑定')
    expect(bodyAt(1).card.components).toHaveLength(1)
    expect(bodyAt(1).card.buttons).toEqual([])
  })
  it('retains navigation for an empty list and rejects more than eight options', async () => {
    await send(source(), { ...card, buttons: [{ label: '新建终端', token: 'b'.repeat(36) }] })
    expect(bodyAt().card.components).toHaveLength(1)
    expect(bodyAt().card.buttons.map((item: any) => item.text)).toEqual(['新建终端'])
    const tooMany = { ...card, buttons: Array.from({ length: 9 }, (_, index) => ({ label: `Host ${index}`, token: String(index).repeat(36), kind: 'option' as const })) }
    const pending = choices.reply(source(), tooMany).catch(error => error)
    await vi.advanceTimersByTimeAsync(500)
    expect((await pending).message).toContain('BUTTONS_INVALID')
    expect(request).toHaveBeenCalledOnce()
  })
  it('cancels a queued render after stopping during token retrieval', async () => {
    let resolve!: (value: string) => void
    token.mockImplementation(() => new Promise<string>(done => { resolve = done }))
    const pending = choices.reply(source(), card).catch(error => error)
    await vi.advanceTimersByTimeAsync(0)
    queue.stop(); resolve('at_secret')
    expect(await pending).toBeInstanceOf(Error)
    expect(request).not.toHaveBeenCalled()
  })
  it('drops cached cards on stop and rejects old instances after restart', async () => {
    await send(); const event = callback()
    queue.stop()
    await choices.receiveFromSocket(event, receive)
    expect(receive).not.toHaveBeenCalled()
    queue = new AdapterQueue()
    choices = createInfoflowChoices({ queue, accountId: '99', token, request, diagnostic })
    await choices.receiveFromSocket(event, receive)
    expect(receive).not.toHaveBeenCalled()
  })
})

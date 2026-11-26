import { marked } from 'marked'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GatewayOutputRelay } from '../src/main/backend/imGateway/gatewayOutputRelay'
import { publishTerminalOutput, subscribeTerminalOutput } from '../src/main/backend/terminal/terminalOutputEvents'
import { AdapterQueue } from '../src/main/backend/imGateway/adapterUtils'
import { createInfoflowScreenSender, infoflowRenderUrl, infoflowScreenText } from '../src/main/backend/imGateway/infoflowScreen'
import type { GatewayMessage, GatewayScreenSender } from '../src/main/backend/imGateway/gatewayTypes'

vi.mock('node:timers/promises', () => ({ setTimeout: (ms: number, _value: unknown, options: { signal: AbortSignal }) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(resolve, ms)
  options.signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')) }, { once: true })
}) }))
const message: GatewayMessage = { provider: 'infoflow', accountId: '99', tenantId: 'tenant', conversationId: 'alice', senderId: 'user-id', conversationType: 'direct', messageId: 'message', text: '', createdAt: 0 }
let queue: AdapterQueue
let request: ReturnType<typeof vi.fn<typeof fetch>>
let token: ReturnType<typeof vi.fn<() => Promise<string>>>
let send: GatewayScreenSender
const response = (body: any, created = true) => ({ errcode: 0, data: { ok: true, recognized: true, updated: true, created, caller: body.caller, receiver: body.receiver, card_info: { card_id: body.card_id, revision: created ? 1 : 2 } } })
const bodyAt = (index: number) => JSON.parse(request.mock.calls[index][1]!.body as string)
const deliver = async (text: string, previousId?: string, target = message) => {
  const pending = send(target, text, previousId)
  await vi.advanceTimersByTimeAsync(target.conversationType === 'group' ? 3100 : 500)
  return pending
}
beforeEach(() => {
  vi.useFakeTimers()
  queue = new AdapterQueue(500)
  token = vi.fn(async () => 'at_test')
  request = vi.fn(async (_url, init) => new Response(JSON.stringify(response(JSON.parse(init!.body as string)))))
  send = createInfoflowScreenSender({ queue, accountId: '99', token, request })
})
afterEach(() => { queue.stop(); vi.useRealTimers() })
describe('Infoflow screen cards', () => {
  it('records rendering HTTP and business failures without card content or credentials', async () => {
    const diagnostic = vi.fn()
    send = createInfoflowScreenSender({ queue, accountId: '99', token, request, diagnostic })
    request.mockResolvedValueOnce(new Response('private response', { status: 403 }))
    await expect(send(message, 'private screen')).rejects.toThrow('CARD_FAILED')
    expect(diagnostic).toHaveBeenCalledWith('card_request_failed', expect.objectContaining({ stage: 'card_render', httpStatus: 403 }))
    request.mockResolvedValueOnce(new Response(JSON.stringify({ errcode: 19, errmsg: 'private response' })))
    const pending = expect(send(message, 'private screen')).rejects.toThrow('CARD_FAILED')
    await vi.advanceTimersByTimeAsync(500); await pending
    expect(diagnostic).toHaveBeenCalledWith('card_response_failed', expect.objectContaining({ stage: 'card_render', reason: 'response_contract_rejected', platformCode: 19, ok: 'missing', updated: 'missing' }))
    token.mockRejectedValueOnce(new Error('private token'))
    const auth = expect(send(message, 'private screen')).rejects.toThrow('CARD_FAILED')
    await vi.advanceTimersByTimeAsync(500); await auth
    expect(diagnostic).toHaveBeenCalledWith('card_failed', { stage: 'auth' })
    expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/private|at_test/)
  })
  it('accepts a successful gateway envelope without relaxing inner render validation', async () => {
    const diagnostic = vi.fn()
    send = createInfoflowScreenSender({ queue, accountId: '99', token, request, diagnostic })
    request.mockImplementation(async (_url, init) => new Response(JSON.stringify({ code: 'ok', data: response(JSON.parse(init!.body as string)) })))
    const id = await deliver('screen')
    expect(diagnostic).toHaveBeenCalledWith('card_rendered', expect.objectContaining({ cardId: id, created: true, revision: 1, responseEnvelope: 'wrapped' }))
    request.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'ok', data: { errcode: 40000, errmsg: 'private detail' } })))
    const pending = send(message, 'update', id).catch(error => error)
    await vi.advanceTimersByTimeAsync(500)
    expect(await pending).toBeInstanceOf(Error)
    expect(diagnostic).toHaveBeenCalledWith('card_response_failed', expect.objectContaining({ cardId: id, platformCode: 40000, responseEnvelope: 'wrapped', failedChecks: expect.stringContaining('errcode') }))
    expect(request).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/private detail|at_test/)
  })
  it.each(['missing errcode', 'updated false', 'outer error'])('reports the precise rejection for %s without accepting ambiguous success', async mode => {
    const diagnostic = vi.fn()
    send = createInfoflowScreenSender({ queue, accountId: '99', token, request, diagnostic })
    request.mockImplementation(async (_url, init) => {
      const result: any = response(JSON.parse(init!.body as string))
      if (mode === 'missing errcode') delete result.errcode
      if (mode === 'updated false') result.data.updated = false
      if (mode === 'outer error') result.code = 'error'
      return new Response(JSON.stringify(result))
    })
    await expect(send(message, 'private screen')).rejects.toThrow('CARD_FAILED')
    const fields = diagnostic.mock.calls.find(call => call[0] === 'card_response_failed')![1]
    expect(fields.failedChecks).toBe(mode === 'missing errcode' ? 'errcode' : mode === 'updated false' ? 'data.updated' : 'envelope')
    expect(fields.errcodePresent).toBe(mode !== 'missing errcode')
    expect(fields.updated).toBe(mode === 'updated false' ? 'false' : 'true')
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private screen')
    expect(diagnostic.mock.calls.some(call => call[0] === 'card_rendered')).toBe(false)
  })
  it('refreshes actual render payloads from changing terminal events with one card identity', async () => {
    const diagnostic = vi.fn(); const failed = vi.fn(); const textSend = vi.fn(async () => {})
    send = createInfoflowScreenSender({ queue, accountId: '99', token, request, diagnostic })
    request.mockImplementation(async (_url, init) => new Response(JSON.stringify(response(JSON.parse(init!.body as string), request.mock.calls.length === 1))))
    let screen = 'Working'
    const relay = new GatewayOutputRelay({ binding: { panelId: 'panel', sessionId: 'session' }, message,
      terminal: { list: async () => [], write: async () => {}, read: async () => screen,
        subscribe: (binding, receive) => subscribeTerminalOutput(binding.sessionId, receive) },
      valid: async () => true, send: textSend, sendScreen: send, failed })
    try {
      publishTerminalOutput('session', '\x1b[HWorking')
      await vi.advanceTimersByTimeAsync(1000)
      screen = 'Still working'; publishTerminalOutput('session', '\x1b[HStill working')
      await vi.advanceTimersByTimeAsync(3000)
      screen = 'Finished'; publishTerminalOutput('session', '\x1b[HFinished')
      await vi.advanceTimersByTimeAsync(3000)
      expect(request).toHaveBeenCalledTimes(3)
      expect(new Set([0, 1, 2].map(i => bodyAt(i).card_id)).size).toBe(1)
      expect([0, 1, 2].map(i => bodyAt(i).card.components[0].text)).toEqual(['Working', 'Still working', 'Finished'])
      expect(diagnostic.mock.calls.filter(call => call[0] === 'card_rendered').map(call => call[1].created)).toEqual([true, false, false])
      expect(textSend).not.toHaveBeenCalled(); expect(failed).not.toHaveBeenCalled()
    } finally { relay.stop(); await relay.drain() }
  })
  it('records fetch DNS failure from the error cause', async () => {
    const diagnostic = vi.fn()
    send = createInfoflowScreenSender({ queue, accountId: '99', token, request, diagnostic })
    request.mockRejectedValueOnce(Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND', hostname: 'private host' } }))
    await expect(send(message, 'private screen')).rejects.toThrow('CARD_FAILED')
    expect(diagnostic).toHaveBeenCalledWith('card_failed', { stage: 'card_render', networkCode: 'ENOTFOUND' })
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private')
  })
  it.each([['apiin.im.baidu.com', 'http://apiin.im.baidu.com'], ['custom.example.com', 'https://custom.example.com']])('uses configured domain %s for card rendering', async (apiDomain, origin) => {
    send = createInfoflowScreenSender({ queue, accountId: '99', token, request, apiDomain })
    await deliver('screen')
    expect(request.mock.calls[0][0]).toBe(origin + '/api/v1/robot/card/bubble-workflow-card/render')
  })

  it('creates one display-only card and updates its identity with new request instances', async () => {
    const id = await deliver('first')
    request.mockImplementation(async (_url, init) => new Response(JSON.stringify(response(JSON.parse(init!.body as string), false))))
    expect(await deliver('second', id)).toBe(id)
    expect(await deliver('third', id)).toBe(id)
    const bodies = [0, 1, 2].map(bodyAt)
    expect(new Set(bodies.map(body => body.card_id))).toEqual(new Set([id]))
    expect(new Set(bodies.map(body => body.card_instance_id)).size).toBe(3)
    for (const body of bodies) {
      expect(body).toMatchObject({ card_type: 'general_form', receiver: { type: 'user', id: 'alice' }, caller: { caller_name: 'aiopsterm_terminal_output' }, refresh_default_intermediate_state: false })
      expect(body.card.buttons).toEqual([])
      expect(body.card.components).toHaveLength(1)
      expect(body.card.components[0]).toMatchObject({ component_id: 'terminal_screen', type: 'text' })
    }
    expect(bodies[1].card.components[0].text).toBe('second')
    expect(request.mock.calls[0][0]).toBe(infoflowRenderUrl)
    expect(request.mock.calls[0][1]).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer-at_test', 'Content-Type': 'application/json; charset=utf-8' } })
  })
  it('uses a new identity for the next interaction and accepts server-side recreation', async () => {
    const id = await deliver('first')
    expect(await deliver('expired state', id)).toBe(id)
    expect(await deliver('next interaction')).not.toBe(id)
    expect(request).toHaveBeenCalledTimes(3)
  })
  it('renders literal terminal content without code boxes, headings or active links', async () => {
    const text = '# Heading\n```\n  nested\n````\n[link](https://example.com)'
    await deliver(text)
    const visible = bodyAt(0).card.components[0].text
    expect(bodyAt(0).question).toBeUndefined()
    expect(visible).not.toContain('```')
    const html = await marked.parse(visible)
    expect(html).not.toMatch(/<(pre|code|a|h1|blockquote|ul)\b/)
    expect(html).toContain('# Heading')
    expect(html).toContain('[link]')
    expect(html.match(/<br>/g)).toHaveLength(4)
    const indent = await marked.parse(infoflowScreenText('    code\n- item\n<at id="all"> & text'))
    expect(indent).not.toMatch(/<(pre|code|at|ul)\b/)
    expect(indent).toContain('&lt;at')
  })
  it('routes groups with their original string ID', async () => {
    await deliver('group screen', undefined, { ...message, conversationType: 'group', conversationId: '9223372036854775810' })
    expect(bodyAt(0).receiver).toEqual({ type: 'group', id: '9223372036854775810' })
  })
  it.each(['conversationId', 'senderId', 'tenantId', 'accountId', 'conversationType'] as const)('never reuses an existing card across a different %s', async field => {
    const id = await deliver('private')
    const other = { ...message, [field]: field === 'conversationType' ? 'group' : 'other' } as GatewayMessage
    const pending = send(other, 'must not send', id).catch(error => error)
    await vi.advanceTimersByTimeAsync(3100)
    expect(await pending).toBeInstanceOf(Error)
    expect(request).toHaveBeenCalledOnce()
  })
  it.each(['errcode', 'ok', 'recognized', 'updated', 'card_id', 'receiver', 'caller', 'created'])('rejects invalid %s without a fallback send or retry', async field => {
    const id = await deliver('first')
    request.mockImplementation(async (_url, init) => {
      const result = response(JSON.parse(init!.body as string), false)
      if (field === 'errcode') result.errcode = 1
      else if (field === 'card_id') result.data.card_info.card_id = 'another-card'
      else if (field === 'receiver') result.data.receiver = { type: 'user', id: 'another-user' }
      else if (field === 'caller') result.data.caller = { caller_name: 'another-caller' }
      else if (field === 'created') delete (result.data as any).created
      else (result.data as any)[field] = false
      return new Response(JSON.stringify(result))
    })
    const pending = send(message, 'changed', id).catch(error => error)
    await vi.advanceTimersByTimeAsync(30000)
    expect(await pending).toBeInstanceOf(Error)
    expect(request).toHaveBeenCalledTimes(2)
  })
  it.each(['network', 'http', 'json', 'token'])('does not retry a %s failure', async failure => {
    if (failure === 'network') request.mockRejectedValue(new Error('private error'))
    if (failure === 'http') request.mockResolvedValue(new Response('', { status: 500 }))
    if (failure === 'json') request.mockResolvedValue(new Response('bad JSON'))
    if (failure === 'token') token.mockRejectedValue(new Error('private token error'))
    const pending = send(message, 'screen').catch(error => error)
    await vi.advanceTimersByTimeAsync(30000)
    expect((await pending).message).toBe('IM_GATEWAY_INFOFLOW_CARD_FAILED')
    expect(request).toHaveBeenCalledTimes(failure === 'token' ? 0 : 1)
  })
  it('serializes updates while a prior network request is still in flight', async () => {
    const id = await deliver('first')
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    request.mockImplementationOnce(async (_url, init) => { await gate; return new Response(JSON.stringify(response(JSON.parse(init!.body as string), false))) })
    const second = send(message, 'second', id)
    await vi.advanceTimersByTimeAsync(500)
    const third = send(message, 'third', id)
    await vi.advanceTimersByTimeAsync(500)
    expect(request).toHaveBeenCalledTimes(2)
    release(); await second; await vi.advanceTimersByTimeAsync(500); await third
    expect([bodyAt(1).card.components[0].text, bodyAt(2).card.components[0].text]).toEqual(['second', 'third'])
  })
  it('rechecks binding validity after queueing and after token acquisition', async () => {
    await deliver('first')
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const blocker = queue.run(async () => gate)
    await vi.advanceTimersByTimeAsync(0)
    let valid = true
    const pending = send(message, 'queued', undefined, async () => valid).catch(error => error)
    await vi.advanceTimersByTimeAsync(0); valid = false; release(); await blocker
    await vi.advanceTimersByTimeAsync(500)
    expect(await pending).toBeInstanceOf(Error)
    expect(request).toHaveBeenCalledOnce()
    valid = true
    token.mockImplementationOnce(async () => { valid = false; return 'at_test' })
    const next = send(message, 'revoked', undefined, async () => valid).catch(error => error)
    await vi.advanceTimersByTimeAsync(500)
    expect(await next).toBeInstanceOf(Error)
    expect(request).toHaveBeenCalledOnce()
  })
  it('times out a stalled render request without retrying', async () => {
    request.mockImplementation(async (_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new Error('timeout')), { once: true })
    }))
    const timeout = new AbortController()
    const spy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal)
    const pending = send(message, 'screen').catch(error => error)
    await vi.advanceTimersByTimeAsync(0)
    expect(spy).toHaveBeenCalledWith(15000)
    timeout.abort()
    expect((await pending).message).toBe('IM_GATEWAY_INFOFLOW_CARD_FAILED')
    expect(request).toHaveBeenCalledOnce()
    spy.mockRestore()
  })
  it('aborts in-flight requests and never starts queued requests after stop', async () => {
    let signal!: AbortSignal
    request.mockImplementation(async (_url, init) => {
      signal = init!.signal!
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
    })
    const first = send(message, 'first').catch(error => error)
    await vi.advanceTimersByTimeAsync(0)
    const second = send(message, 'second').catch(error => error)
    queue.stop()
    expect(await first).toBeInstanceOf(Error)
    expect(await second).toBeInstanceOf(Error)
    expect(signal.aborted).toBe(true)
    expect(request).toHaveBeenCalledOnce()
  })
})

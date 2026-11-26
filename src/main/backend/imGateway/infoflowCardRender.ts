import { infoflowApiOrigin } from '@shared/imGatewayInfoflow'
import { infoflowFailureFields } from './infoflowDiagnostics'
import type { GatewayDiagnostic } from './gatewayTypes'

export type InfoflowCardComponent = { component_id: string; type: 'text'; text: string } | { component_id: string; type: 'single-select'; description: string; options: { value: string }[] }

export type InfoflowCardBody = {
  card_id: string
  card_type: 'general_form'
  card_instance_id: string
  refresh_default_intermediate_state: false
  receiver: { type: 'group' | 'user'; id: string }
  caller: { caller_name: string; request_id: string }
  question?: string
  card: { components: InfoflowCardComponent[]; buttons: { event_key: string; text: string }[] }
}

const flagState = (value: unknown) => value === true ? 'true' : value === false ? 'false' : value === undefined ? 'missing' : 'invalid'

// Called inside the adapter's serial queue; credentials and payloads never enter diagnostics.
export const renderInfoflowCard = async (body: InfoflowCardBody, options: {
  token: string; signal: AbortSignal; apiDomain?: string; request?: typeof fetch; diagnostic?: GatewayDiagnostic
}): Promise<{ created: boolean; revision?: number }> => {
  const trace = { cardId: body.card_id, cardInstanceId: body.card_instance_id }
  const started = Date.now()
  options.diagnostic?.('card_render_started', { ...trace, stage: 'card_render', cardKind: body.caller.caller_name === 'aiopsterm_terminal_output' ? 'screen' : 'choices' })
  const response = await (options.request || fetch)(infoflowApiOrigin(options.apiDomain) + '/api/v1/robot/card/bubble-workflow-card/render', {
    method: 'POST', redirect: 'error',
    headers: { Authorization: `Bearer-${options.token}`, 'Content-Type': 'application/json; charset=utf-8' },
    signal: AbortSignal.any([options.signal, AbortSignal.timeout(15000)]), body: JSON.stringify(body)
  })
  if (!response.ok) {
    options.diagnostic?.('card_request_failed', { ...trace, stage: 'card_render', httpStatus: response.status })
    throw new Error('IM_GATEWAY_INFOFLOW_CARD_FAILED')
  }
  const envelope = await response.json()
  // Some API gateways wrap the documented result in code/data. Only unwrap
  // a successful envelope; the inner errcode and all success flags remain required.
  const wrapped = envelope?.errcode === undefined && envelope?.code === 'ok' && envelope?.data?.errcode !== undefined
  const result = wrapped ? envelope.data : envelope
  const data = result?.data
  const checks: [string, boolean][] = [
    ['envelope', envelope?.code === undefined || envelope.code === 'ok' || envelope.code === 0],
    ['errcode', result?.errcode === 0],
    ['data.ok', data?.ok === true],
    ['data.recognized', data?.recognized === true],
    ['data.updated', data?.updated === true],
    ['data.created', typeof data?.created === 'boolean'],
    ['data.card_info.card_id', data?.card_info?.card_id === body.card_id],
    ['data.receiver', data?.receiver?.type === body.receiver.type && data?.receiver?.id === body.receiver.id],
    ['data.caller', data?.caller?.caller_name === body.caller.caller_name]
  ]
  const failedChecks = checks.filter(([, ok]) => !ok).map(([field]) => field).join(',')
  if (failedChecks) {
    options.diagnostic?.('card_response_failed', {
      ...trace, stage: 'card_render', reason: 'response_contract_rejected', httpStatus: response.status,
      failedChecks, responseEnvelope: wrapped ? 'wrapped' : 'direct',
      errcodePresent: result?.errcode !== undefined,
      ok: flagState(data?.ok), recognized: flagState(data?.recognized), updated: flagState(data?.updated), created: flagState(data?.created),
      envelopeCode: envelope?.code === 'ok' ? 'ok' : envelope?.code === undefined ? 'missing' : 'other',
      ...infoflowFailureFields({ response: { data: envelope } })
    })
    throw new Error('IM_GATEWAY_INFOFLOW_CARD_FAILED')
  }
  const rendered = { created: data.created as boolean, ...(Number.isSafeInteger(data.card_info.revision) ? { revision: data.card_info.revision as number } : {}) }
  options.diagnostic?.('card_rendered', { ...trace, ...rendered, responseEnvelope: wrapped ? 'wrapped' : 'direct', elapsedMs: Math.max(0, Date.now() - started) })
  return rendered
}

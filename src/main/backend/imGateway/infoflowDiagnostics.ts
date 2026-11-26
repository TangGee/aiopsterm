import { Logger } from '@core-workspace/infoflow-sdk-nodejs'
import type { GatewayDiagnostic } from './gatewayTypes'

const networkCodes = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'ENETUNREACH', 'EHOSTUNREACH', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID', 'ERR_SSL_UNSAFE_LEGACY_RENEGOTIATION_DISABLED']
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
const numericCode = (value: unknown): number | undefined => {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^-?\d{1,12}$/.test(value))) return
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : undefined
}
export const infoflowFailureFields = (error: unknown): Record<string, string | number | boolean> => {
  const value = record(error)
  const cause = record(value.cause)
  const response = record(value.response)
  const body = record(response.data)
  const detail = [value.code, cause.code, value.message, typeof error === 'string' ? error : ''].filter(item => typeof item === 'string').join(' ')
  const networkCode = networkCodes.find(code => new RegExp(`\\b${code}\\b`).test(detail))
  const httpStatus = numericCode(response.status ?? value.status)
  const sdkCode = /^InfoFlow API Error: [\s\S]* \(errcode: (-?\d{1,12})\)$/.exec(typeof value.message === 'string' ? value.message : '')?.[1]
  const platformCode = numericCode(record(body.data).errcode ?? body.errcode ?? body.code ?? value.errcode ?? sdkCode)
  const fields: Record<string, string | number | boolean> = {}
  if (networkCode) fields.networkCode = networkCode
  if (httpStatus !== undefined && httpStatus >= 100 && httpStatus <= 599) fields.httpStatus = httpStatus
  if (platformCode !== undefined) fields.platformCode = platformCode
  if (value.name === 'TimeoutError' || value.isTimeout === true || /\btimeout\b/i.test(detail)) fields.timeout = true
  if (value.isDnsError === true) fields.dnsFailure = true
  if (value.isConnectionRefused === true) fields.connectionRefused = true
  return fields
}
const jsonRecord = (value: unknown) => {
  if (typeof value !== 'string' || value.length > 65536) return record(value)
  try { return record(JSON.parse(value)) } catch { return {} }
}

export class InfoflowDiagnosticLogger extends Logger {
  private framesReceived = 0
  private businessFrames = 0
  private controlFrames = 0
  private responseFrames = 0
  private lastFrameAt = 0
  snapshot() { return { framesReceived: this.framesReceived, businessFrames: this.businessFrames, controlFrames: this.controlFrames, responseFrames: this.responseFrames, lastFrameAt: this.lastFrameAt } }
  constructor(private diagnostic?: GatewayDiagnostic) { super() }
  // Never forward SDK log text or arguments: they include credentials and message bodies.
  override error(message?: unknown, ...args: unknown[]) {
    const text = typeof message === 'string' ? message : ''
    const stage = text.startsWith('[TokenManager.') ? 'auth' : text.startsWith('[Phase 1]') ? 'endpoint' : text.startsWith('[Phase 2]') ? 'websocket' : 'sdk'
    const details = record(args[0])
    const fields = { ...infoflowFailureFields(args[0]), ...infoflowFailureFields(text), stage, reason: stage === 'auth' ? 'auth_request_failed' : 'sdk_error' }
    const status = /^(?:Error HTTP Status: |HTTP )(\d{3})\b/.exec(text) || /\bHTTP (\d{3})\b/.exec(typeof details.errorMessage === 'string' ? details.errorMessage : '')
    if (status) Object.assign(fields, { httpStatus: Number(status[1]) })
    const body = text === 'Error Response Data:' || text === 'Full response:' ? jsonRecord(args[0]) : stage === 'auth' ? details : {}
    const platformCode = numericCode(record(body.data).errcode ?? body.errcode ?? body.code)
    if (platformCode !== undefined) Object.assign(fields, { platformCode })
    if (stage === 'auth' && body.code !== undefined) Object.assign(fields, { reason: 'auth_response_rejected' })
    this.diagnostic?.('sdk_failed', fields)
  }
  override warn(message?: unknown) {
    const reason = typeof message === 'string' && message.startsWith('[dispatchPrivateMessage] MsgType') ? 'missing_private_message_type'
      : typeof message === 'string' && message.startsWith('[dispatchGroupMessage] msgtype') ? 'missing_group_message_type' : 'sdk_warning'
    this.diagnostic?.('sdk_warning', { reason })
  }
  override info(message?: unknown, ...args: unknown[]) {
    // The SDK reports endpoint HTTP and business responses at info level, even on failure.
    if (message === '[handleMessage] 收到原始数据, 长度:') {
      this.framesReceived += 1
      this.lastFrameAt = Date.now()
    } else if (message === '[handleMessage] 处理 DATA 帧, 准备分发事件') {
      this.businessFrames += 1
      this.diagnostic?.('data_frame', { count: this.businessFrames })
    } else if (message === '[handleMessage] 处理 CONTROL 帧') {
      this.controlFrames += 1
    } else if (message === '[handleMessage] 处理 RESPONSE 帧') {
      this.responseFrames += 1
    } else if (message === '  响应状态:') {
      const httpStatus = numericCode(args[0])
      if (httpStatus !== undefined && httpStatus >= 100 && httpStatus <= 599) this.diagnostic?.('endpoint_response', { stage: 'endpoint', httpStatus })
    } else if (message === '  响应 Body:') {
      const platformCode = numericCode(jsonRecord(args[0]).code)
      if (platformCode !== undefined && platformCode !== 0) this.diagnostic?.('endpoint_failed', { stage: 'endpoint', platformCode, reason: 'endpoint_response_rejected' })
    }
  }
  override debug() {} override trace() {}
}

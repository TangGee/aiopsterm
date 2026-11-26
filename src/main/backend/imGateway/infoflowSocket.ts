import { EventEmitter } from 'node:events'
import { WSClient, type WSClientOptions } from '@core-workspace/infoflow-sdk-nodejs'

// SDK 0.1.7 stores callbacks in its own map, then also emits Node events.
// Register a native listener on this instance only to absorb the second error
// emission. Normal SDK error handlers still update the gateway status.
export const guardInfoflowSocketErrors = (socket: WSClient) => {
  const dispatcher: unknown = Reflect.get(socket, 'eventDispatcher')
  if (!(dispatcher instanceof EventEmitter)) throw new Error('IM_GATEWAY_INFOFLOW_SDK_INCOMPATIBLE')
  EventEmitter.prototype.addListener.call(dispatcher, 'error', () => {})
  // SDK 0.1.7 routes any top-level groupid to group system events first.
  // Recognize the documented card envelope before that routing; otherwise an
  // extra platform groupid field can swallow a valid TRIGGER callback.
  const dispatchFrame = Reflect.get(dispatcher, 'dispatchFrame')
  if (typeof dispatchFrame === 'function') {
    Reflect.set(dispatcher, 'dispatchFrame', async (payload: unknown, headers: unknown) => {
      if (payload !== null && typeof payload === 'object' && 'EventType' in payload && payload.EventType === 'TRIGGER' &&
        'taskContext' in payload && payload.taskContext !== null && typeof payload.taskContext === 'object' &&
        'subscriptionType' in payload.taskContext && payload.taskContext.subscriptionType === 'infoflow.interaction.submit') {
        await Reflect.get(dispatcher, 'dispatch').call(dispatcher, 'infoflow.card.submit', payload)
        return
      }
      await dispatchFrame.call(dispatcher, payload, headers)
    })
  }
}

export const createInfoflowSocket = (options: WSClientOptions, signal: AbortSignal): WSClient => {
  class StoppableClient extends WSClient {
    override async connect() {
      if (signal.aborted) return
      let timer: ReturnType<typeof setTimeout> | undefined
      let cancel: () => void = () => {}
      let expired = false
      const deadline = new Promise<never>((_resolve, reject) => {
        cancel = () => { expired = true; reject(new Error('IM_GATEWAY_INFOFLOW_CONNECTION_FAILED')) }
        timer = setTimeout(cancel, 30000)
        timer.unref?.()
        signal.addEventListener('abort', cancel, { once: true })
      })
      const connect = super.connect().finally(() => {
        if (signal.aborted || expired) this.disconnect()
      })
      try { await Promise.race([connect, deadline]) }
      catch { this.disconnect(); throw new Error('IM_GATEWAY_INFOFLOW_CONNECTION_FAILED') }
      finally {
        if (timer) clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
      }
    }
  }
  const socket = new StoppableClient(options)
  guardInfoflowSocketErrors(socket)
  return socket
}

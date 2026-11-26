import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'
import type { BrowserWindow } from 'electron'
import type { SshTerminalEventSink } from '../src/main/backend/ssh/sshTerminalTypes'
import { terminalAuthRequests } from '../src/main/backend/terminal/terminalAuthRequests'
import { createSshTerminalSessionAuthRuntime } from '../src/main/backend/ssh/sshTerminalSessionAuthRuntime'

const mocks = vi.hoisted(() => ({ sink: undefined as SshTerminalEventSink | undefined, log: vi.fn() }))
vi.mock('electron', async () => {
  const { tmpdir } = await import('os')
  const { EventEmitter } = await import('events')
  return { app: { getPath: tmpdir }, BrowserWindow: { getFocusedWindow: () => null }, ipcMain: new EventEmitter() }
})
vi.mock('../src/main/backend/ssh/sshTerminal', () => ({ createSshTerminalSession: (_id: string, _options: unknown, sink: SshTerminalEventSink) => { mocks.sink = sink; return {} } }))
vi.mock('../src/main/backend/app/runtimeLog', () => ({ logRuntimeEvent: mocks.log }))

afterEach(() => { terminalAuthRequests.cancelSession('session'); mocks.log.mockClear(); vi.useRealTimers() })
const harness = async () => {
  const { ipcMain } = await import('electron')
  const { createMainTerminalRuntime } = await import('../src/main/terminalRuntime.js')
  const send = vi.fn()
  const owner = { webContents: { send } } as unknown as BrowserWindow
  const main = createMainTerminalRuntime({ focusWindow: () => owner })
  main.createSshTerminal(owner, 'session', { kind: 'ssh', assetId: 'asset' })
  const sink = mocks.sink!
  const target = { host: 'host.test', username: 'deploy', port: 22, asset: { id: 'asset' } }
  const runtime = createSshTerminalSessionAuthRuntime({ id: 'session', target: target as never, sink, lifecycleBase: { kind: 'ssh' }, sendLifecycle: event => ({ ...event, id: 'session', at: Date.now() }) })
  const begin = () => runtime.requestPassword(target as never, 'target')
  return { main, target, runtime, begin, sink, owner, send, ipc: ipcMain as unknown as EventEmitter }
}

describe('desktop terminal authentication shared with IM', () => {
  it('rejects terminal writes at the backend when a prompt opens after a control request was queued', async () => {
    const { main, begin, owner } = await harness()
    const write = vi.fn()
    main.sessions.set('session', { id: 'session', kind: 'ssh', window: owner, process: { write } } as never)
    const pending = begin()
    await expect(main.writeTerminalBySessionId('session', 'must-not-be-queued')).resolves.toMatchObject({ ok: false, errorCode: 'TERMINAL_AUTH_REQUIRED' })
    expect(write).not.toHaveBeenCalled()
    const request = terminalAuthRequests.current('session')!
    terminalAuthRequests.submit('session', request.nonce, ['password'])
    await pending
  })
  it('routes IM input into the actual SSH password prompt and closes the desktop modal on completion', async () => {
    const { begin, target, send, ipc } = await harness()
    const pending = begin()
    const request = terminalAuthRequests.current('session')!
    expect(request.id).toBe('session-password')
    expect(send).toHaveBeenCalledWith('terminal:keyboard-interactive:request', expect.objectContaining({ id: request.id }))
    expect(terminalAuthRequests.submit('session', request.nonce, ['test-private-password'])).toBe(true)
    await pending
    expect(target).toHaveProperty('password', 'test-private-password')
    expect(send).toHaveBeenCalledWith('terminal:keyboard-interactive:result', expect.objectContaining({ id: request.id, status: 'success' }))
    expect(ipc.listenerCount(`terminal:keyboard-interactive:response:${request.id}`)).toBe(0)
    expect(terminalAuthRequests.current('session')).toBeUndefined()
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('test-private-password')
  })
  it('gives a desktop response precedence and rejects a late IM response', async () => {
    const { begin, owner, ipc, target } = await harness()
    const pending = begin()
    const request = terminalAuthRequests.current('session')!
    ipc.emit(`terminal:keyboard-interactive:response:${request.id}`, { sender: {} }, ['wrong-window'])
    expect(terminalAuthRequests.current('session')).toBeDefined()
    ipc.emit(`terminal:keyboard-interactive:response:${request.id}`, { sender: owner.webContents }, ['desktop-value'])
    expect(terminalAuthRequests.submit('session', request.nonce, ['late-value'])).toBe(false)
    await pending
    expect(target).toHaveProperty('password', 'desktop-value')
  })
  it('cancels authentication and clears the desktop dialog without submitting input', async () => {
    const { begin, send } = await harness()
    const pending = begin()
    const request = terminalAuthRequests.current('session')!
    const rejected = expect(pending).rejects.toThrow('canceled')
    expect(terminalAuthRequests.cancel('session', request.nonce)).toBe(true)
    await rejected
    expect(send).toHaveBeenCalledWith('terminal:keyboard-interactive:result', expect.objectContaining({ status: 'canceled', final: true }))
  })
  it('expires authentication using the existing desktop timeout', async () => {
    vi.useFakeTimers()
    const { begin, send } = await harness()
    const pending = begin()
    const request = terminalAuthRequests.current('session')!
    const rejected = expect(pending).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(request.timeoutMs + 1)
    await rejected
    expect(terminalAuthRequests.submit('session', request.nonce, ['late'])).toBe(false)
    expect(send).toHaveBeenCalledWith('terminal:keyboard-interactive:result', expect.objectContaining({ status: 'timeout' }))
  })
  it('removes a request when the SSH session is closed', async () => {
    const { begin, sink } = await harness()
    const pending = begin()
    const rejected = expect(pending).rejects.toThrow('canceled')
    sink.closed?.('session')
    await rejected
    expect(terminalAuthRequests.current('session')).toBeUndefined()
  })
  it('does not expose external MCP authentication through the IM registry', async () => {
    const { main, ipc, owner } = await harness()
    const pending = main.requestKeyboardInteractiveFromFocusedWindow({ id: 'external-prompt', connectionId: 'external-connection', host: 'host.test', port: 22, username: 'deploy', prompts: [{ prompt: 'Password:', echo: false }], attempts: 1, maxAttempts: 1, timeoutMs: 10000 })
    expect(terminalAuthRequests.current('external-connection')).toBeUndefined()
    expect(terminalAuthRequests.current('session')).toBeUndefined()
    ipc.emit('terminal:keyboard-interactive:response:external-prompt', { sender: owner.webContents }, ['external-value'])
    await expect(pending).resolves.toEqual({ responses: ['external-value'] })
  })
})

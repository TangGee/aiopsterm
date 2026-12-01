import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ThreadedTerminalCoreRequest,
  ThreadedTerminalCoreResponse,
  ThreadedTerminalCreateOptions,
  ThreadedTerminalScreenSnapshot
} from '@/services/terminal/threadedTerminalProtocol'

type TestWorkerScope = {
  onmessage: ((event: MessageEvent<ThreadedTerminalCoreRequest>) => void) | null
  postMessage: (message: ThreadedTerminalCoreResponse) => void
  setTimeout: typeof setTimeout
  clearTimeout: typeof clearTimeout
}

const createOptions = (): ThreadedTerminalCreateOptions => ({
  terminalId: 'core-worker-terminal',
  sessionId: 'session-1',
  groupId: 'group-1',
  surface: 'workspace',
  cols: 24,
  rows: 5,
  visible: true,
  priority: 'active',
  settings: {
    terminalType: 'xterm-256color',
    fontFamily: 'JetBrains Mono',
    fontSize: 13,
    lineHeight: 1,
    cursorBlink: false,
    cursorStyle: 'block',
    scrollBack: 100
  },
  theme: {
    background: '#000000',
    foreground: '#ffffff',
    cursor: '#ffffff'
  }
})

const waitFor = async <T>(callback: () => T | undefined | false, timeoutMs = 1500): Promise<T> => {
  const startedAt = Date.now()
  for (;;) {
    const value = callback()
    if (value) return value
    if (Date.now() - startedAt > timeoutMs) throw new Error('Timed out waiting for threaded core worker test condition.')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const latestScreen = (messages: ThreadedTerminalCoreResponse[]) =>
  messages.filter((message): message is Extract<ThreadedTerminalCoreResponse, { type: 'screen' }> => message.type === 'screen').at(-1)?.snapshot

const visibleText = (snapshot: ThreadedTerminalScreenSnapshot) => snapshot.lines.map((line) => line.text.trim()).join('\n')

describe('threadedTerminalCoreWorker', () => {
  let originalSelfDescriptor: PropertyDescriptor | undefined
  let scope: TestWorkerScope
  let messages: ThreadedTerminalCoreResponse[]

  beforeEach(async () => {
    vi.resetModules()
    messages = []
    scope = {
      onmessage: null,
      postMessage: (message) => {
        messages.push(message)
      },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis)
    }
    originalSelfDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'self')
    Object.defineProperty(globalThis, 'self', {
      configurable: true,
      value: scope
    })
    await import('@/services/terminal/threadedTerminalCoreWorker')
    await waitFor(() => messages.some((message) => message.type === 'ready'))
  })

  afterEach(() => {
    scope.onmessage?.({ data: { type: 'dispose', terminalId: createOptions().terminalId } } as MessageEvent<ThreadedTerminalCoreRequest>)
    if (originalSelfDescriptor) {
      Object.defineProperty(globalThis, 'self', originalSelfDescriptor)
    } else {
      delete (globalThis as { self?: unknown }).self
    }
  })

  const send = (message: ThreadedTerminalCoreRequest) => {
    scope.onmessage?.({ data: message } as MessageEvent<ThreadedTerminalCoreRequest>)
  }

  const createTerminal = async () => {
    send({ type: 'create', requestId: 'create-1', options: createOptions() })
    await waitFor(() => messages.some((message) => message.type === 'created'))
  }

  it('reads queued shell output beyond the viewport before any render notification', async () => {
    await createTerminal()
    const terminalId = createOptions().terminalId
    send({ type: 'visibility', terminalId, visible: false, priority: 'background' })
    send({ type: 'data', terminalId, data: 'old\r\n'.repeat(80) + '/home/user/work/test\r\nfile.txt' })
    send({ type: 'read-screen', terminalId, requestId: 'shell', tailLines: 5 })
    const result = await waitFor(() => messages.find((m): m is Extract<ThreadedTerminalCoreResponse, { type: 'read-screen-result' }> => m.type === 'read-screen-result' && m.requestId === 'shell'))
    expect(result.text).toContain('/home/user/work/test')
    expect(result.text).toContain('file.txt')
  })

  it('captures a one-shot alternate-buffer menu and its selected row without further output', async () => {
    await createTerminal()
    const terminalId = createOptions().terminalId
    send({ type: 'data', terminalId, data: '\x1b[?1049h\x1b[HUpdate available\r\n\x1b[7m1. Update now\x1b[0m\r\n2. Skip\r\nenter / esc' })
    send({ type: 'read-screen', terminalId, requestId: 'menu', capture: true })
    const result = await waitFor(() => messages.find((m): m is Extract<ThreadedTerminalCoreResponse, { type: 'read-screen-result' }> => m.type === 'read-screen-result' && m.requestId === 'menu'))
    expect(result.text).toContain('Update available')
    expect(result.text).toContain('2. Skip')
    expect(result.capture?.lines[1].runs).toEqual(expect.arrayContaining([expect.objectContaining({ text: '1. Update now', inverse: true, fg: '#000000', bg: '#ffffff' })]))
    expect(result.capture?.lines[0].runs?.[0].text).toContain('Update available')
  })

  it.each(['workspace', 'codex'] as const)('preserves bare LF columns in ConPTY redraws on %s', async (surface) => {
    const options = { ...createOptions(), surface }
    send({ type: 'create', requestId: 'create-codex', options })
    await waitFor(() => messages.some((message) => message.type === 'created'))
    // ConPTY redraw captured on Windows: line feeds retain column two.
    send({
      type: 'data', terminalId: options.terminalId,
      data: '\x1b[1;2H\x1b[K\n\x1b[K\n CURSOR_abc123\x1b[K\x1b[3;16H'
    })
    const snapshot = await waitFor(() => {
      const next = latestScreen(messages)
      return next?.lines.some((line) => line.text.includes('CURSOR_abc123')) ? next : undefined
    })
    expect(snapshot.lines.find((line) => line.y === 2)?.text.trimEnd()).toBe('  CURSOR_abc123')
    expect(snapshot.cursorX).toBe(15)
    expect(snapshot.cursorY).toBe(2)

    send({ type: 'data', terminalId: options.terminalId, data: '\r\nNEXT' })
    const next = await waitFor(() => {
      const screen = latestScreen(messages)
      return screen?.lines.some((line) => line.text.includes('NEXT')) ? screen : undefined
    })
    expect(next.lines.find((line) => line.y === 3)?.text.trimEnd()).toBe('NEXT')
    expect(next.cursorX).toBe(4)
  })

  it.each(['workspace', 'codex'] as const)('keeps the ConPTY cursor row when a small %s viewport grows', async (surface) => {
    const options = { ...createOptions(), surface }
    send({ type: 'create', options })
    await waitFor(() => messages.some((message) => message.type === 'created'))
    send({ type: 'settings', terminalId: options.terminalId, theme: options.theme,
      settings: { ...options.settings, windowsPty: { backend: 'conpty', buildNumber: 26100 } } })
    send({ type: 'data', terminalId: options.terminalId,
      data: Array.from({ length: 10 }, (_, index) => `line${index}`).join('\r\n') })
    const before = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot?.lines.some((line) => line.text.includes('line9')) ? snapshot : undefined
    })
    expect(before.cursorY).toBe(4)
    expect(before.baseY).toBe(5)
    send({ type: 'resize', terminalId: options.terminalId, cols: 40, rows: 10 })
    const grown = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot?.rows === 10 ? snapshot : undefined
    })
    expect(grown.cursorY).toBe(4)
    expect(grown.baseY).toBe(5)
    expect(grown.lines.find((line) => line.y === 4)?.text.trimEnd()).toBe('line9')
    expect(grown.lines.filter((line) => line.y >= 5).every((line) => !line.text.trim())).toBe(true)
    send({ type: 'data', terminalId: options.terminalId, data: '\x1b[10;35HEDGE\x1b[6n' })
    const redrawn = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot?.lines.some((line) => line.text.includes('EDGE')) ? snapshot : undefined
    })
    expect(redrawn.cursorY).toBe(9)
    expect(redrawn.cursorX).toBe(38)
    expect(messages).toContainEqual({ type: 'data', terminalId: options.terminalId, data: '\x1b[10;39R' })
  })

  it('retains Unix scrollback reflow when the viewport grows', async () => {
    await createTerminal()
    const terminalId = createOptions().terminalId
    send({ type: 'data', terminalId, data: Array.from({ length: 10 }, (_, index) => `line${index}`).join('\r\n') })
    await waitFor(() => latestScreen(messages)?.lines.some((line) => line.text.includes('line9')))
    send({ type: 'resize', terminalId, cols: 40, rows: 10 })
    const grown = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot?.rows === 10 ? snapshot : undefined
    })
    expect(grown.cursorY).toBe(9)
    expect(grown.baseY).toBe(0)
    expect(grown.lines[0].text.trimEnd()).toBe('line0')
  })

  it('publishes cursor visibility for redraws and cursor-only mode changes', async () => {
    await createTerminal()
    const terminalId = createOptions().terminalId
    send({ type: 'data', terminalId, data: '\x1b[2;3HINPUT' })
    const initial = await waitFor(() => {
      const screen = latestScreen(messages)
      return screen?.lines.some((line) => line.text.includes('INPUT')) ? screen : undefined
    })
    expect(initial.cursorVisible).toBe(true)

    send({ type: 'data', terminalId, data: '\x1b[?25l' })
    const hidden = await waitFor(() => {
      const screen = latestScreen(messages)
      return screen && screen.seq > initial.seq ? screen : undefined
    })
    expect(hidden.cursorVisible).toBe(false)
    expect(hidden.dirtyRows).toContain(initial.cursorY)

    send({ type: 'data', terminalId, data: '\x1b[5;1HFOOTER' })
    const footer = await waitFor(() => {
      const screen = latestScreen(messages)
      return screen?.lines.some((line) => line.text.includes('FOOTER')) ? screen : undefined
    })
    expect(footer.cursorVisible).toBe(false)
    expect(footer.cursorY).toBe(4)

    send({ type: 'data', terminalId, data: '\x1b[2;3H\x1b[?25h' })
    const shown = await waitFor(() => {
      const screen = latestScreen(messages)
      return screen && screen.seq > footer.seq ? screen : undefined
    })
    expect(shown.cursorVisible).toBe(true)
    expect(shown.cursorX).toBe(2)
    expect(shown.cursorY).toBe(1)
    expect(shown.dirtyRows).toEqual(expect.arrayContaining([1, 4]))
  })

  it.each([{ initialRows: 5, rows: 5 }, { initialRows: 38, rows: 47 }, { initialRows: 47, rows: 38 }])(
    'preserves restored history when the parser grows from $initialRows to $rows rows before ConPTY output',
    async ({ initialRows, rows }) => {
      const options = { ...createOptions(), cols: 100, rows: initialRows }
      options.settings.windowsPty = { backend: 'conpty', buildNumber: 19045 }
      const terminalId = options.terminalId
      const history = Array.from({ length: 9 }, (_, index) => `RESTORED_ROW_${index}`).join('\r\n') + '\r\n'
      send({ type: 'create', options, initialData: history })
      await waitFor(() => messages.some((message) => message.type === 'created'))
      send({ type: 'resize', terminalId, cols: 100, rows })
      send({ type: 'data', terminalId, sessionId: 'new-shell', preserveHistory: true, data: '\x1b[' })
      send({ type: 'data', terminalId, sessionId: 'new-shell', data: '2J\x1b[m\x1b[HWindows PowerShell\r\n\x1b[3;1HPS > ' })
      const read = async (requestId: string) => {
        send({ type: 'read-screen', terminalId, requestId, tailLines: 1000 })
        return await waitFor(() => messages.find((message): message is Extract<ThreadedTerminalCoreResponse, { type: 'read-screen-result' }> => message.type === 'read-screen-result' && message.requestId === requestId))
      }
      const restored = await read('restored')
      for (let index = 0; index < 9; index++) expect(restored.text).toContain(`RESTORED_ROW_${index}`)
      const screen = await waitFor(() => { const value = latestScreen(messages); return value?.lines.some((line) => line.text.includes('PS >')) ? value : undefined })
      expect(screen.lines.find((line) => line.y === 0)?.text.trim()).toBe('Windows PowerShell')
      expect(screen.cursorY).toBe(2)
      expect(screen.cursorX).toBe(5)
      send({ type: 'data', terminalId, sessionId: 'new-shell', data: 'echo after' })
      expect((await read('continued')).text).toContain('PS > echo after')
      send({ type: 'data', terminalId, sessionId: 'new-shell', data: '\x1b[3J\x1b[2J\x1b[H' })
      expect((await read('cleared')).text).not.toContain('RESTORED_ROW_')
    }
  )

  it('checkpoints only normal history while an alternate-screen program is visible', async () => {
    await createTerminal()
    const terminalId = createOptions().terminalId
    send({ type: 'data', terminalId, data: 'NORMAL_HISTORY\r\n' })
    await waitFor(() => { const snapshot = latestScreen(messages); return snapshot && visibleText(snapshot).includes('NORMAL_HISTORY') })
    send({ type: 'data', terminalId, data: '\x1b[?1049h\x1b[2J\x1b[HALT_PRIVATE' })
    await waitFor(() => { const snapshot = latestScreen(messages); return snapshot && visibleText(snapshot).includes('ALT_PRIVATE') })
    send({ type: 'read-screen', terminalId, requestId: 'recovery', tailLines: 1000, normalBuffer: true })
    const result = await waitFor(() => messages.find((message): message is Extract<ThreadedTerminalCoreResponse, { type: 'read-screen-result' }> => message.type === 'read-screen-result' && message.requestId === 'recovery'))
    expect(result.text).toContain('NORMAL_HISTORY')
    expect(result.text).not.toContain('ALT_PRIVATE')
  })
  it('keeps the visible snapshot at the bottom while output grows', async () => {
    await createTerminal()
    send({
      type: 'data',
      terminalId: createOptions().terminalId,
      data: Array.from({ length: 18 }, (_item, index) => `line-${index}\r\n`).join('')
    })

    const first = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot && visibleText(snapshot).includes('line-17') ? snapshot : undefined
    })
    expect(first.viewportY).toBe(first.baseY)

    send({ type: 'data', terminalId: createOptions().terminalId, data: 'after-find\r\n' })
    const next = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot && snapshot.seq > first.seq && visibleText(snapshot).includes('after-find') ? snapshot : undefined
    })

    expect(next.viewportY).toBe(next.baseY)
    expect(visibleText(next)).toContain('after-find')
  })

  it('only acknowledges flow-controlled batches and preserves their session identity', async () => {
    await createTerminal()
    send({ type: 'data', terminalId: createOptions().terminalId, data: 'display-only\n' })
    send({ type: 'data', terminalId: createOptions().terminalId, sessionId: 'session-a', data: 'backend-a\n' })
    send({ type: 'session', terminalId: createOptions().terminalId, sessionId: 'session-b' })
    send({ type: 'data', terminalId: createOptions().terminalId, sessionId: 'session-b', data: 'backend-b\n' })

    await waitFor(() => messages.filter((message) => message.type === 'consumed').length === 2)
    expect(messages.filter((message) => message.type === 'consumed')).toEqual([
      {
        type: 'consumed',
        terminalId: createOptions().terminalId,
        sessionId: 'session-a',
        bytes: new TextEncoder().encode('backend-a\n').length
      },
      {
        type: 'consumed',
        terminalId: createOptions().terminalId,
        sessionId: 'session-b',
        bytes: new TextEncoder().encode('backend-b\n').length
      }
    ])
  })

  it('keeps incremental dirty rows narrow after a full scroll snapshot', async () => {
    await createTerminal()
    send({
      type: 'data',
      terminalId: createOptions().terminalId,
      data: Array.from({ length: 12 }, (_item, index) => `jump-line-${index}\n`).join('')
    })

    const jump = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot?.fullReason === 'jump' && visibleText(snapshot).includes('jump-line-11') ? snapshot : undefined
    })

    send({ type: 'data', terminalId: createOptions().terminalId, data: '\rprobe' })
    const incremental = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot && snapshot.seq > jump.seq && !snapshot.full && visibleText(snapshot).includes('probe') ? snapshot : undefined
    })

    expect(incremental.lines.length).toBeLessThanOrEqual(2)
    expect(incremental.dirtyRows.length).toBeLessThanOrEqual(2)
  })

  it('searches the full scrollback, scrolls to the match, and clears search highlights', async () => {
    await createTerminal()
    send({
      type: 'data',
      terminalId: createOptions().terminalId,
      data: Array.from({ length: 18 }, (_item, index) => `${index === 2 ? 'first-needle' : `line-${index}`}\n`).join('')
    })

    const bottom = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot && visibleText(snapshot).includes('line-17') ? snapshot : undefined
    })

    send({
      type: 'search',
      terminalId: createOptions().terminalId,
      query: 'first-needle',
      direction: 'next',
      incremental: true
    })
    const searched = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot && snapshot.seq > bottom.seq && snapshot.fullReason === 'search' && visibleText(snapshot).includes('first-needle')
        ? snapshot
        : undefined
    })
    const matchLine = searched.lines.find((line) => line.text.includes('first-needle'))

    expect(searched.viewportY).toBeLessThan(bottom.viewportY)
    expect(matchLine?.highlights).toEqual(expect.arrayContaining([
      expect.objectContaining({
        text: 'first-needle',
        fg: '#111827',
        bg: '#facc15',
        bold: true
      })
    ]))

    send({ type: 'search-clear', terminalId: createOptions().terminalId })
    const cleared = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot && snapshot.seq > searched.seq && snapshot.fullReason === 'search' ? snapshot : undefined
    })
    expect(cleared.lines.flatMap((line) => line.highlights || []).filter((run) => run.bg)).toEqual([])
  })

  it('emits title and progress protocol events from OSC sequences', async () => {
    await createTerminal()
    send({ type: 'data', terminalId: createOptions().terminalId, data: '\x1b]2;Build active\x07' })

    const title = await waitFor(() =>
      messages.find((message): message is Extract<ThreadedTerminalCoreResponse, { type: 'title' }> => message.type === 'title' && message.title === 'Build active')
    )
    expect(title).toEqual({ type: 'title', terminalId: createOptions().terminalId, title: 'Build active' })

    const titleCount = messages.filter((message) => message.type === 'title').length
    send({ type: 'data', terminalId: createOptions().terminalId, data: '\x1b]2;root@dev-host:~\x07' })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(messages.filter((message) => message.type === 'title')).toHaveLength(titleCount)

    send({ type: 'data', terminalId: createOptions().terminalId, data: '\x1b]9;4;1;33\x07' })
    const progress = await waitFor(() =>
      messages.find((message): message is Extract<ThreadedTerminalCoreResponse, { type: 'progress' }> => message.type === 'progress' && message.progress?.value === 33)
    )
    expect(progress).toEqual({
      type: 'progress',
      terminalId: createOptions().terminalId,
      progress: expect.objectContaining({ status: 'running', value: 33 })
    })

    send({ type: 'data', terminalId: createOptions().terminalId, data: '\x1b]9;4;0;0\x07' })
    const reset = await waitFor(() =>
      messages.find((message): message is Extract<ThreadedTerminalCoreResponse, { type: 'progress' }> => message.type === 'progress' && message.progress === null)
    )
    expect(reset).toEqual({ type: 'progress', terminalId: createOptions().terminalId, progress: null })
  })

  it('preserves user scrollback on output and returns to bottom on input', async () => {
    await createTerminal()
    send({
      type: 'data',
      terminalId: createOptions().terminalId,
      data: Array.from({ length: 18 }, (_item, index) => `line-${index}\r\n`).join('')
    })
    const bottom = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot && visibleText(snapshot).includes('line-17') ? snapshot : undefined
    })

    send({ type: 'scroll-lines', terminalId: createOptions().terminalId, amount: -3 })
    const scrolled = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot && snapshot.seq > bottom.seq && snapshot.viewportY < snapshot.baseY ? snapshot : undefined
    })

    send({ type: 'data', terminalId: createOptions().terminalId, data: 'background-output\n' })
    const stillScrolled = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot && snapshot.seq > scrolled.seq ? snapshot : undefined
    })
    expect(stillScrolled.viewportY).toBeLessThan(stillScrolled.baseY)

    send({ type: 'input', terminalId: createOptions().terminalId, data: 'x' })
    const afterInput = await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot && snapshot.seq > stillScrolled.seq && snapshot.viewportY === snapshot.baseY ? snapshot : undefined
    })
    expect(afterInput.viewportY).toBe(afterInput.baseY)
  })

  it('exports xterm cell widths for wide glyph rendering', async () => {
    await createTerminal()
    send({ type: 'data', terminalId: createOptions().terminalId, data: 'a你b\n' })

    const snapshot = await waitFor(() => {
      const next = latestScreen(messages)
      return next?.lines.some((line) => line.text.includes('a你b')) ? next : undefined
    })
    const line = snapshot.lines.find((item) => item.text.includes('a你b'))
    expect(line?.runs?.[0]).toMatchObject({
      x: 0,
      text: expect.stringContaining('a你b'),
      chars: expect.arrayContaining(['a', '你', 'b'])
    })
    expect(line?.runs?.[0].widths?.slice(0, 3)).toEqual([1, 2, 1])
    expect(line?.runs?.[0].columns).toBeGreaterThanOrEqual(4)
  })

  it('emits a dirty row when only ANSI style changes on a cursor-addressed TUI row', async () => {
    await createTerminal()
    send({ type: 'data', terminalId: createOptions().terminalId, data: 'top\nstatus\nprompt\n' })
    const initial = await waitFor(() => {
      const next = latestScreen(messages)
      return next && visibleText(next).includes('prompt') ? next : undefined
    })

    send({
      type: 'data',
      terminalId: createOptions().terminalId,
      data: '\x1b[2;1H\x1b[38;2;10;20;30mWorking\x1b[39m\x1b[4;1H'
    })
    const firstFrame = await waitFor(() => {
      const next = latestScreen(messages)
      return next && next.seq > initial.seq && next.lines.some((line) => line.text.includes('Working')) ? next : undefined
    })
    const firstWorkingLine = firstFrame.lines.find((line) => line.text.includes('Working'))
    expect(firstWorkingLine?.cells?.[0]).toMatchObject({ x: 0, fg: '#0a141e', bold: undefined })

    send({
      type: 'data',
      terminalId: createOptions().terminalId,
      data: '\x1b[2;1H\x1b[1;38;2;200;100;50mWorking\x1b[0m\x1b[4;1H'
    })
    const secondFrame = await waitFor(() => {
      const next = latestScreen(messages)
      return next && next.seq > firstFrame.seq && next.lines.some((line) => line.text.includes('Working')) ? next : undefined
    })
    const secondWorkingLine = secondFrame.lines.find((line) => line.text.includes('Working'))

    expect(secondFrame.dirtyRows).toContain(firstWorkingLine?.y)
    expect(secondWorkingLine?.cells?.[0]).toMatchObject({ x: 0, fg: '#c86432', bold: true })
  })

  it('uses separate theme palettes for ANSI black foreground and background', async () => {
    const options = createOptions()
    send({
      type: 'create',
      requestId: 'create-ansi-background-1',
      options: {
        ...options,
        terminalId: 'core-worker-ansi-background',
        theme: {
          background: '#f5f7fb',
          foreground: '#263245',
          cursor: '#2f6fed',
          black: '#172033',
          ansiBackground: {
            black: 'rgba(245, 247, 251, 0.94)'
          }
        }
      }
    })
    await waitFor(() => messages.some((message) => message.type === 'created' && message.terminalId === 'core-worker-ansi-background'))

    send({
      type: 'data',
      terminalId: 'core-worker-ansi-background',
      data: '\x1b[30mF\x1b[0m \x1b[40mB\x1b[0m\n'
    })
    const frame = await waitFor(() => {
      const next = latestScreen(messages.filter((message) => message.type !== 'screen' || message.snapshot.terminalId === 'core-worker-ansi-background'))
      return next?.lines.some((line) => line.text.includes('F B')) ? next : undefined
    })
    const line = frame.lines.find((item) => item.text.includes('F B'))

    expect(line?.cells).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: 'F', fg: '#172033', bg: undefined }),
        expect.objectContaining({ text: 'B', bg: 'rgba(245, 247, 251, 0.94)' })
      ])
    )
  })

  it('uses the shared dirty snapshot path for Codex and workspace terminal output', async () => {
    send({
      type: 'create',
      requestId: 'create-codex-1',
      options: {
        ...createOptions(),
        terminalId: 'core-worker-codex',
        sessionId: 'codex-session-1',
        surface: 'codex'
      }
    })
    await waitFor(() => messages.some((message) => message.type === 'created' && message.terminalId === 'core-worker-codex'))
    await waitFor(() => {
      const snapshot = messages
        .filter((message): message is Extract<ThreadedTerminalCoreResponse, { type: 'screen' }> => message.type === 'screen')
        .find((message) => message.snapshot.terminalId === 'core-worker-codex' && message.snapshot.fullReason === 'create')
      return snapshot?.snapshot
    })

    send({
      type: 'data',
      terminalId: 'core-worker-codex',
      data: 'Codex\n\x1b[2;1HWorking\x1b[K\x1b[3;1H'
    })
    const codexFrame = await waitFor(() => {
      const next = latestScreen(messages.filter((message) => message.type !== 'screen' || message.snapshot.terminalId === 'core-worker-codex'))
      return next && visibleText(next).includes('Working') && next.fullReason !== 'create' ? next : undefined
    })

    expect(codexFrame.full).toBe(false)
    expect(codexFrame.dirtyRows).toContain(1)

    await createTerminal()
    send({ type: 'data', terminalId: createOptions().terminalId, data: 'workspace\n' })
    const workspaceFrame = await waitFor(() => {
      const next = latestScreen(messages.filter((message) => message.type !== 'screen' || message.snapshot.terminalId === createOptions().terminalId))
      return next && visibleText(next).includes('workspace') && next.fullReason !== 'create' ? next : undefined
    })
    expect(workspaceFrame.full).toBe(false)
  })

  it('reads selected text from the full scrollback buffer with wrapped rows and wide glyph cells', async () => {
    await createTerminal()
    send({
      type: 'data',
      terminalId: createOptions().terminalId,
      data: [
        'line-0\r\n',
        'wide-你-tail\r\n',
        'soft-wrap-part-one-',
        'part-two\r\n',
        'line-4\r\n',
        'line-5\r\n',
        'line-6\r\n',
        'line-7\r\n',
        'line-8\r\n'
      ].join('')
    })
    await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot && snapshot.baseY > 0 ? snapshot : undefined
    })

    send({
      type: 'read-selection',
      terminalId: createOptions().terminalId,
      requestId: 'selection-1',
      range: {
        start: { x: 5, y: 1 },
        end: { x: 8, y: 3 }
      }
    })

    const result = await waitFor(() =>
      messages.find((message): message is Extract<ThreadedTerminalCoreResponse, { type: 'read-selection-result' }> =>
        message.type === 'read-selection-result' && message.requestId === 'selection-1'
      )
    )
    expect(result.text).toContain('你-')
    expect(result.text).toContain('soft-wrap-part-one-part-two')
  })

  it('forwards xterm mouse tracking reports through the core worker', async () => {
    await createTerminal()
    send({ type: 'data', terminalId: createOptions().terminalId, data: '\x1b[?1000h\x1b[?1006h' })
    await waitFor(() => {
      const snapshot = latestScreen(messages)
      return snapshot?.modes?.mouseTrackingMode === 'vt200' ? snapshot : undefined
    })

    send({
      type: 'mouse-event',
      terminalId: createOptions().terminalId,
      event: {
        x: 8,
        y: 10,
        col: 1,
        row: 2,
        button: 'left',
        action: 'down'
      }
    })

    const data = await waitFor(() =>
      messages.find((message): message is Extract<ThreadedTerminalCoreResponse, { type: 'data' }> =>
        message.type === 'data' && message.data.includes('\x1b[<0;2;3M')
      )
    )
    expect(data.data).toBe('\x1b[<0;2;3M')
  })
})

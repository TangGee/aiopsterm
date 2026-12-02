import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import {
  createTerminalWorkspaceShellRuntime,
  createTerminalWorkspaceShellState
} from '@/services/terminal/terminalWorkspaceShellRuntime'
import type { ClipboardTextReadResult } from '@/services/app/clipboardRuntime'
import type { TerminalView } from '@/services/terminal/terminalWorkspaceViewRuntime'
import type { TerminalPanel, useWorkspaceStore } from '@/stores/workspace'
import { installUiFocusCoordinator } from '@/services/app/uiFocusCoordinator'

type WorkspaceStore = ReturnType<typeof useWorkspaceStore>

const createPanel = (patch: Partial<TerminalPanel> = {}): TerminalPanel => ({
  id: 'panel-1',
  title: 'Local',
  cwd: '~',
  output: 'existing output',
  outputSegments: [],
  status: 'ready',
  kind: 'terminal',
  ...patch
})

const createMouseEvent = (patch: Partial<MouseEvent> = {}) => ({
  button: 0,
  clientX: 120,
  clientY: 80,
  ctrlKey: false,
  metaKey: false,
  preventDefault: vi.fn(),
  ...patch
}) as unknown as MouseEvent

const createKeyboardEvent = (patch: Partial<KeyboardEvent> = {}) => ({
  key: '',
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
  ...patch
}) as unknown as KeyboardEvent

const createTerminalView = (selection = '') => ({
  terminal: {
    clear: vi.fn(),
    clearSelection: vi.fn(),
    getSelection: vi.fn(() => selection)
  },
  lastOutput: 'existing output'
}) as unknown as TerminalView

const createWorkspace = (panel = createPanel()) => {
  const panels = [panel]
  const workspace = {
    activePanelId: panel.id,
    selectPanelForLifecycle: vi.fn((panelId: string) => {
      if (!panels.some((item) => item.id === panelId)) return false
      workspace.activePanelId = panelId
      return true
    }),
    activatePanelSurface: vi.fn((panelId: string) => {
      if (!panels.some((item) => item.id === panelId)) return false
      workspace.selectPanelForLifecycle(panelId)
      return true
    }),
    canForkSshPanel: vi.fn(() => false),
    closeAllPanels: vi.fn(),
    closeOthers: vi.fn(),
    closePanel: vi.fn((panelId: string) => {
      const target = panels.find((item) => item.id === panelId)
      if (target) target.status = 'closed'
    }),
    createPanel: vi.fn((direction?: 'right' | 'below') => {
      const next = createPanel({
        id: `panel-${panels.length + 1}`,
        title: `Panel ${panels.length + 1}`,
        split: direction
      })
      panels.push(next)
      workspace.selectPanelForLifecycle(next.id)
      return next
    }),
    openLocalTerminalPanel: vi.fn(async (options?: { cwd?: string }) => {
      const next = workspace.createPanel()
      next.sessionId = `session-${panels.length}`
      next.status = 'running'
      next.cwd = options?.cwd || next.cwd
      return next
    }),
    discardPendingTerminalPanel: vi.fn(),
    ensureFileSessionForTerminalPanel: vi.fn(async () => undefined),
    forkSshPanel: vi.fn(),
    panels,
    renamePanel: vi.fn((panelId: string, title: string) => {
      const target = panels.find((item) => item.id === panelId)
      if (target) target.title = title
    }),
    replaceTerminalOutput: vi.fn((panelId: string, output: string) => {
      const target = panels.find((item) => item.id === panelId)
      if (target) target.output = output
    }),
    rightPanelOpen: false,
    setRightPanelOpen: vi.fn((open: boolean) => {
      workspace.rightPanelOpen = open
    }),
    runTerminalCommand: vi.fn(async () => ({ status: 'allow' as const })),
    selectedContexts: [] as Array<{ id: string; kind: string; label: string; detail?: string }>,
    setSelectedContexts: vi.fn((contexts) => {
      workspace.selectedContexts = contexts
    }),
    sendChat: vi.fn(async () => undefined),
    setTopNotice: vi.fn(),
    settingsShortcuts: [],
    shortcutRecording: { actionId: null, tempShortcut: '' },
    terminalSettings: {
      middleMouseEvent: 'contextMenu',
      pinchZoomStatus: true,
      rightMouseEvent: 'contextMenu'
    },
    unsplitPanel: vi.fn()
  }
  return workspace as unknown as WorkspaceStore
}

const createRuntime = (options: {
  afterDomUpdate?: () => void | Promise<void>
  copyToClipboard?: (text: string) => Promise<boolean>
  dashboardVisible?: boolean
  readClipboard?: () => Promise<ClipboardTextReadResult>
  selection?: string
  workspace?: WorkspaceStore
} = {}) => {
  const state = createTerminalWorkspaceShellState()
  const workspace = options.workspace ?? createWorkspace()
  const terminalView = createTerminalView(options.selection ?? '')
  const terminalViews = new Map<string, TerminalView>([[workspace.activePanelId, terminalView]])
  const calls = {
    closeCommandDialog: vi.fn(),
    closeSearchOverlay: vi.fn(),
    disconnectTerminalPanel: vi.fn(async () => true),
    findNext: vi.fn(),
    findPrevious: vi.fn(),
    focusActivePanel: vi.fn(),
    focusCommandDialogInput: vi.fn(),
    focusPanel: vi.fn(),
    getCommandDialogInput: vi.fn(() => null as HTMLTextAreaElement | null),
    hideSuggestions: vi.fn(),
    clearSearchFromButton: vi.fn(),
    openCommandDialog: vi.fn(),
    openTerminalDashboardAssets: vi.fn(),
    openTerminalDashboardSettings: vi.fn(),
    openTerminalDashboardInlineCommand: vi.fn(),
    toggleTerminalDashboardLayout: vi.fn(),
    openSearchOverlay: vi.fn(),
    reconnectTerminalPanel: vi.fn(async (panel: TerminalPanel) => {
      panel.sessionId = 'session-1'
      panel.status = 'running'
      return true
    }),
    refitAfterLayoutChange: vi.fn(),
    scheduleVisibleTerminalFit: vi.fn(),
    startLocalTerminalForPanel: vi.fn(async () => true),
    startSshTerminalForPanel: vi.fn(async () => true),
    syncTerminalView: vi.fn(),
    terminalFontSizeForPanel: vi.fn(() => 12),
    updateFontSize: vi.fn(),
    updateSelectionButtonPosition: vi.fn()
  }
  const commandDialog = { visible: false, panelId: workspace.activePanelId }
  const runtime = createTerminalWorkspaceShellRuntime(
    {
      workspace,
      state,
      terminalViews,
      terminalDashboardVisible: ref(Boolean(options.dashboardVisible)),
      searchOverlayPanelId: ref(''),
      commandDialog,
      ...calls
    },
    {
      afterDomUpdate: options.afterDomUpdate ?? vi.fn(async () => undefined),
      copyToClipboard: options.copyToClipboard ?? vi.fn(async () => true),
      getViewportSize: () => ({ innerWidth: 300, innerHeight: 260 }),
      readClipboard: options.readClipboard ?? vi.fn(async (): Promise<ClipboardTextReadResult> => ({ ok: true, text: 'pwd\n' }))
    }
  )
  return { calls, commandDialog, runtime, state, terminalView, terminalViews, workspace }
}

describe('terminalWorkspaceShellRuntime', () => {
  it('consumes Escape for a menu but preserves Escape for terminal applications', async () => {
    const { runtime } = createRuntime()
    const passthrough = createKeyboardEvent({ key: 'Escape' })
    await runtime.handleShortcut(passthrough)
    expect(passthrough.preventDefault).not.toHaveBeenCalled()
    expect(passthrough.stopPropagation).not.toHaveBeenCalled()
    runtime.openTerminalMenu(createMouseEvent(), 'panel-1')
    const dismissed = createKeyboardEvent({ key: 'Escape' })
    await runtime.handleShortcut(dismissed)
    expect(dismissed.preventDefault).toHaveBeenCalledOnce()
    expect(dismissed.stopPropagation).toHaveBeenCalledOnce()
  })
  it.each(['clear', 'copy', 'copy-empty', 'font-increase', 'font-decrease', 'connection', 'unsplit', 'escape'])('restores terminal keyboard focus after the %s menu action', async (action) => {
    const button = document.createElement('button')
    const input = document.createElement('textarea')
    document.body.append(button, input)
    const { calls, runtime, state } = createRuntime({
      selection: action === 'copy-empty' ? '' : 'output',
      afterDomUpdate: async () => { button.remove() }
    })
    calls.focusPanel.mockImplementation(() => {
      expect(button.isConnected).toBe(false)
      expect(state.termMenu.visible).toBe(false)
      input.focus()
    })
    try {
      runtime.openTerminalMenu(createMouseEvent(), 'panel-1')
      button.focus()
      if (action === 'clear') await runtime.clearTerminal('panel-1')
      if (action.startsWith('copy')) await runtime.copySelection('panel-1')
      if (action === 'font-increase') await runtime.increaseFontFromMenu()
      if (action === 'font-decrease') await runtime.decreaseFontFromMenu()
      if (action === 'connection') await runtime.togglePanelConnection('panel-1')
      if (action === 'unsplit') await runtime.unsplitFromTermMenu()
      if (action === 'escape') await runtime.handleShortcut(createKeyboardEvent({ key: 'Escape' }))
      expect(calls.focusPanel).toHaveBeenCalledWith('panel-1')
      expect(document.activeElement).toBe(input)
    } finally {
      button.remove()
      input.remove()
    }
  })

  it.each(['clear', 'font-increase', 'copy', 'connection'])('does not reclaim focus after the user switches panels during %s', async (action) => {
    const { calls, runtime, workspace } = createRuntime({
      selection: 'output',
      afterDomUpdate: async () => { workspace.createPanel() }
    })
    if (action === 'clear') await runtime.clearTerminal('panel-1')
    if (action === 'font-increase') await runtime.increaseFontFromMenu()
    if (action === 'copy') await runtime.copySelection('panel-1')
    if (action === 'connection') await runtime.togglePanelConnection('panel-1')
    expect(calls.focusPanel).not.toHaveBeenCalled()
  })

  it('does not dismiss a new menu when an earlier copy finishes', async () => {
    let finishCopy!: (copied: boolean) => void
    const copied = new Promise<boolean>((resolve) => { finishCopy = resolve })
    const { calls, runtime, state } = createRuntime({ selection: 'output', copyToClipboard: () => copied })
    runtime.openTerminalMenu(createMouseEvent(), 'panel-1')
    const copy = runtime.copySelection('panel-1')
    expect(state.termMenu.visible).toBe(false)
    runtime.openTerminalMenu(createMouseEvent(), 'panel-1')
    finishCopy(true)
    await copy
    expect(state.termMenu.visible).toBe(true)
    expect(calls.focusPanel).not.toHaveBeenCalled()
  })

  it.each(['terminal-close', 'tab-close', 'close-others'])('focuses the remaining active terminal after %s', async (action) => {
    const { calls, runtime, state, workspace } = createRuntime()
    workspace.panels.push(createPanel({ id: 'panel-2' }))
    const close = async () => {
      workspace.panels.splice(0, 1)
      workspace.selectPanelForLifecycle('panel-2')
      return { closed: true, panelId: 'panel-1', terminalStatus: 'none' as const }
    }
    vi.mocked(workspace.closePanel).mockImplementation(close)
    vi.mocked(workspace.closeOthers).mockImplementation(async () => {
      workspace.panels.splice(1)
      return [{ closed: true, panelId: 'panel-2', terminalStatus: 'none' as const }]
    })
    state.menu.panelId = 'panel-1'
    runtime.openTerminalMenu(createMouseEvent(), 'panel-1')
    if (action === 'terminal-close') await runtime.closeTerminalFromMenu()
    if (action === 'tab-close') await runtime.closeSelected()
    if (action === 'close-others') await runtime.closeOtherTabsFromMenu()
    expect(calls.focusPanel).toHaveBeenCalledWith(action === 'close-others' ? 'panel-1' : 'panel-2')
    expect(state.termMenu.visible).toBe(false)
  })

  it('returns keyboard input to the terminal after clicking paste and removing the menu', async () => {
    const menuElement = document.createElement('div')
    const button = document.createElement('button')
    const input = document.createElement('textarea')
    menuElement.append(button)
    document.body.append(menuElement, input)
    const onEnter = vi.fn()
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') onEnter()
    })
    let resolveClipboard!: (result: ClipboardTextReadResult) => void
    const clipboard = new Promise<ClipboardTextReadResult>((resolve) => { resolveClipboard = resolve })
    const { calls, runtime, state } = createRuntime({
      readClipboard: () => clipboard,
      afterDomUpdate: async () => { menuElement.remove() }
    })
    calls.focusPanel.mockImplementation(() => {
      expect(state.termMenu.visible).toBe(false)
      expect(menuElement.isConnected).toBe(false)
      input.focus()
    })
    try {
      runtime.openTerminalMenu(createMouseEvent(), 'panel-1')
      button.focus()
      let paste: Promise<void> | undefined
      button.addEventListener('click', () => { paste = runtime.pasteClipboard('panel-1') })
      button.click()
      expect(state.termMenu.visible).toBe(false)
      resolveClipboard({ ok: true, text: 'pwd' })
      await paste
      expect(calls.focusPanel).toHaveBeenCalledWith('panel-1')
      expect(document.activeElement).toBe(input)
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
      expect(onEnter).toHaveBeenCalledOnce()
    } finally {
      menuElement.remove()
      input.remove()
    }
  })

  it.each(['switch-panel', 'command-dialog', 'new-menu', 'removed-panel'])('does not restore paste focus after %s', async (change) => {
    let resolveClipboard!: (result: ClipboardTextReadResult) => void
    const clipboard = new Promise<ClipboardTextReadResult>((resolve) => { resolveClipboard = resolve })
    const { calls, commandDialog, runtime, state, workspace } = createRuntime({ readClipboard: () => clipboard })
    const paste = runtime.pasteClipboard('panel-1')
    if (change === 'switch-panel') workspace.createPanel()
    if (change === 'command-dialog') commandDialog.visible = true
    if (change === 'new-menu') state.termMenu.visible = true
    if (change === 'removed-panel') workspace.panels.splice(0)
    resolveClipboard({ ok: true, text: 'pwd' })
    await paste
    expect(calls.focusPanel).not.toHaveBeenCalled()
    if (change === 'new-menu') expect(state.termMenu.visible).toBe(true)
  })

  it('restores terminal focus even when the clipboard is empty', async () => {
    const { calls, runtime } = createRuntime({ readClipboard: async () => ({ ok: true, text: '' }) })
    await runtime.pasteClipboard('panel-1')
    expect(calls.focusPanel).toHaveBeenCalledWith('panel-1')
  })

  it('does not reclaim focus after another user interaction during paste', async () => {
    installUiFocusCoordinator()
    let resolveClipboard!: (result: ClipboardTextReadResult) => void
    const clipboard = new Promise<ClipboardTextReadResult>((resolve) => { resolveClipboard = resolve })
    const { calls, runtime } = createRuntime({ readClipboard: () => clipboard })
    const paste = runtime.pasteClipboard('panel-1')
    document.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    resolveClipboard({ ok: true, text: 'pwd' })
    await paste
    expect(calls.focusPanel).not.toHaveBeenCalled()
  })

  it('does not restore focus when the terminal cannot accept pasted input', async () => {
    const { calls, runtime, workspace } = createRuntime()
    vi.mocked(workspace.runTerminalCommand).mockResolvedValue({
      status: 'unavailable', command: 'pwd', panelIds: ['panel-1'], reason: 'Terminal disconnected'
    })
    await runtime.pasteClipboard('panel-1')
    expect(calls.focusPanel).not.toHaveBeenCalled()
  })

  it('owns floating menu state, pointer policies, and tab rename actions', async () => {
    const { calls, runtime, state, workspace } = createRuntime()

    runtime.openMenu(createMouseEvent({ clientX: 999, clientY: 999 }), 'panel-1')
    expect(state.menu.visible).toBe(true)
    expect(state.menu.x).toBe(138)
    expect(state.menu.y).toBe(8)

    await runtime.handleTerminalContextMenu('panel-1', createMouseEvent({ clientX: 999, clientY: 999 }))
    expect(workspace.activePanelId).toBe('panel-1')
    expect(calls.hideSuggestions).toHaveBeenCalledTimes(1)
    expect(state.termMenu.visible).toBe(true)
    expect(state.termMenu.x).toBe(78)
    expect(state.menu.visible).toBe(false)

    runtime.closeTerminalMenusFromDocument()
    expect(state.menu.visible).toBe(false)
    expect(state.termMenu.visible).toBe(false)

    workspace.terminalSettings.middleMouseEvent = 'closeTab'
    const mouseDown = createMouseEvent({ button: 1 })
    await runtime.handleTerminalMouseDown('panel-1', mouseDown)
    expect(mouseDown.preventDefault).toHaveBeenCalledTimes(1)
    expect(workspace.closePanel).toHaveBeenCalledWith('panel-1')

    await runtime.startRename('panel-1', 'Local')
    state.renameText.value = 'Renamed'
    runtime.finishRename()
    expect(workspace.renamePanel).toHaveBeenCalledWith('panel-1', 'Renamed')
    expect(state.renamingId.value).toBe('')
  })

  it('commits a rename once when Enter is followed by a repeated submit', async () => {
    const { runtime, state, workspace } = createRuntime()
    await runtime.startRename('panel-1', 'Local')
    const input = document.createElement('input')
    state.renameInput.value = input
    state.renameText.value = '  New title  '
    runtime.handleRenameKeydown(createKeyboardEvent({ key: 'Enter', target: input }))
    runtime.finishRename()
    expect(workspace.renamePanel).toHaveBeenCalledOnce()
    expect(workspace.renamePanel).toHaveBeenCalledWith('panel-1', 'New title')
  })

  it('preserves a program title update if the rename draft was not edited', async () => {
    const { runtime, workspace } = createRuntime()
    await runtime.startRename('panel-1', 'Local')
    workspace.panels[0].title = 'Program title'
    runtime.finishRename()
    expect(workspace.renamePanel).not.toHaveBeenCalled()
    expect(workspace.panels[0].title).toBe('Program title')
  })

  it.each(['cancelled', 'new interaction', 'removed input'])('does not steal focus after rename setup is %s', async reason => {
    installUiFocusCoordinator()
    let render!: () => void
    const { runtime, state } = createRuntime({ afterDomUpdate: () => new Promise<void>(resolve => { render = resolve }) })
    const tabs = document.createElement('div')
    const input = document.createElement('input')
    input.className = 'terminal-tab-rename-input'
    tabs.append(input)
    document.body.append(tabs)
    state.renameInput.value = input
    const focus = vi.spyOn(input, 'focus')
    try {
      const starting = runtime.startRename('panel-1', 'Local')
      if (reason === 'cancelled') runtime.handleRenameKeydown(createKeyboardEvent({ key: 'Escape' }))
      if (reason === 'new interaction') document.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      if (reason === 'removed input') tabs.remove()
      render()
      await starting
      expect(focus).not.toHaveBeenCalled()
    } finally { tabs.remove() }
  })

  it('does not run terminal shortcuts while the tab title input owns the keyboard', async () => {
    const { runtime, calls, terminalView, workspace } = createRuntime()
    const input = document.createElement('input')
    const dialog = document.createElement('form')
    dialog.className = 'terminal-rename-dialog'
    dialog.append(input)
    for (const key of ['l', 'k', 'm']) {
      await runtime.handleShortcut(createKeyboardEvent({ target: input, key, ctrlKey: true, shiftKey: true }))
    }
    expect(terminalView.terminal.clear).not.toHaveBeenCalled()
    expect(calls.openCommandDialog).not.toHaveBeenCalled()
    expect(workspace.ensureFileSessionForTerminalPanel).not.toHaveBeenCalled()
  })

  it('activates a pane without focusing xterm when the pointer targets an overlay control', () => {
    const { calls, runtime, workspace } = createRuntime()
    const pane = document.createElement('div')
    const overlay = document.createElement('div')
    overlay.dataset.terminalFocusGuard = ''
    const input = document.createElement('textarea')
    overlay.appendChild(input)
    pane.appendChild(overlay)

    runtime.activatePanelFromPointer(createMouseEvent({ target: input, currentTarget: pane }), workspace.panels[0])
    expect(workspace.activePanelId).toBe('panel-1')
    expect(calls.focusPanel).not.toHaveBeenCalled()
    expect(workspace.activatePanelSurface).toHaveBeenLastCalledWith('panel-1', { cause: 'pointer', focusPolicy: 'preserve' })

    const terminalHost = document.createElement('div')
    terminalHost.className = 'xterm-host'
    pane.appendChild(terminalHost)
    runtime.activatePanelFromPointer(createMouseEvent({ target: terminalHost, currentTarget: pane }), workspace.panels[0])
    expect(workspace.activatePanelSurface).toHaveBeenLastCalledWith('panel-1', { cause: 'pointer', focusPolicy: 'target-primary' })
  })

  it('owns terminal copy, paste, clear, font, and selection-to-AI shell actions', async () => {
    const { calls, runtime, state, terminalView, workspace } = createRuntime({
      selection: 'selected output',
      copyToClipboard: vi.fn(async () => true)
    })
    state.menu.visible = true
    state.termMenu.visible = true

    await runtime.copySelection('panel-1')
    expect(workspace.setTopNotice).toHaveBeenCalledWith('终端内容已复制')
    expect(state.menu.visible).toBe(false)
    expect(state.termMenu.visible).toBe(false)

    await runtime.pasteClipboard('panel-1')
    expect(workspace.runTerminalCommand).toHaveBeenCalledWith('panel-1', 'pwd\n', {
      inputText: 'pwd\n',
      shellText: 'pwd\n',
      writeToShell: true,
      source: 'manual-paste'
    })
    expect(calls.syncTerminalView).toHaveBeenCalledWith(workspace.panels[0])

    runtime.clearTerminal('panel-1')
    expect(workspace.replaceTerminalOutput).toHaveBeenCalledWith('panel-1', '')
    expect(terminalView.terminal.clear).toHaveBeenCalledTimes(1)
    expect(terminalView.lastOutput).toBe('')

    runtime.handleTerminalWheel('panel-1', createMouseEvent({ ctrlKey: true, deltaY: -1 } as Partial<WheelEvent>) as WheelEvent)
    runtime.handleTerminalWheel('panel-1', createMouseEvent({ ctrlKey: true, deltaY: 1 } as Partial<WheelEvent>) as WheelEvent)
    expect(calls.updateFontSize).toHaveBeenNthCalledWith(1, 'panel-1', 13)
    expect(calls.updateFontSize).toHaveBeenNthCalledWith(2, 'panel-1', 11)

    state.aiButtonPanelId.value = 'panel-1'
    runtime.chatSelectionToAi('panel-1')
    expect(workspace.rightPanelOpen).toBe(true)
    expect(workspace.selectedContexts).toEqual([
      { id: 'terminal-panel-1', kind: 'hosts', label: 'Terminal selection: selected output' }
    ])
    expect(workspace.sendChat).toHaveBeenCalledWith('Terminal output:\n```\nselected output\n```', undefined, undefined, { skipKnowledgeSearch: true })
    expect(terminalView.terminal.clearSelection).toHaveBeenCalledTimes(1)
    expect(state.aiButtonPanelId.value).toBe('')
  })

  it('owns keyboard shortcuts and clipboard read fallback notices', async () => {
    const { calls, commandDialog, runtime, state, workspace } = createRuntime({
      readClipboard: vi.fn(async (): Promise<ClipboardTextReadResult> => ({ ok: false, error: 'unavailable', message: 'missing bridge' }))
    })
    state.menu.visible = true
    state.termMenu.visible = true
    const terminalHost = document.createElement('div')
    terminalHost.className = 'xterm-host'
    terminalHost.dataset.terminalSurface = 'workspace'

    const searchShortcut = createKeyboardEvent({ ctrlKey: true, altKey: true, key: 'f', target: terminalHost })
    await runtime.handleShortcut(searchShortcut)
    expect(searchShortcut.preventDefault).toHaveBeenCalledTimes(1)
    expect(searchShortcut.stopPropagation).toHaveBeenCalledTimes(1)
    expect(calls.openSearchOverlay).toHaveBeenCalledWith('panel-1')

    calls.openSearchOverlay.mockClear()
    const oldSearchShortcut = createKeyboardEvent({ ctrlKey: true, shiftKey: true, key: 'f', target: terminalHost })
    await runtime.handleShortcut(oldSearchShortcut)
    expect(oldSearchShortcut.preventDefault).not.toHaveBeenCalled()
    expect(oldSearchShortcut.stopPropagation).not.toHaveBeenCalled()
    expect(calls.openSearchOverlay).not.toHaveBeenCalled()

    calls.openSearchOverlay.mockClear()
    const bodySearchShortcut = createKeyboardEvent({ ctrlKey: true, altKey: true, key: 'f', target: document.body })
    await runtime.handleShortcut(bodySearchShortcut)
    expect(bodySearchShortcut.preventDefault).toHaveBeenCalledTimes(1)
    expect(bodySearchShortcut.stopPropagation).toHaveBeenCalledTimes(1)
    expect(calls.openSearchOverlay).toHaveBeenCalledWith('panel-1')

    calls.openSearchOverlay.mockClear()
    const input = document.createElement('input')
    const inputSearchShortcut = createKeyboardEvent({ ctrlKey: true, altKey: true, key: 'f', target: input })
    await runtime.handleShortcut(inputSearchShortcut)
    expect(inputSearchShortcut.preventDefault).not.toHaveBeenCalled()
    expect(inputSearchShortcut.stopPropagation).not.toHaveBeenCalled()
    expect(calls.openSearchOverlay).not.toHaveBeenCalled()

    const codexHost = document.createElement('div')
    codexHost.className = 'xterm-host'
    codexHost.dataset.terminalSurface = 'codex'
    const codexPasteShortcut = createKeyboardEvent({ ctrlKey: true, shiftKey: true, key: 'v', target: codexHost })
    await runtime.handleShortcut(codexPasteShortcut)
    expect(codexPasteShortcut.preventDefault).not.toHaveBeenCalled()
    expect(workspace.runTerminalCommand).not.toHaveBeenCalled()

    await runtime.pasteClipboard('panel-1')
    expect(workspace.setTopNotice).toHaveBeenCalledWith('终端剪贴板读取服务不可用')

    const commandShortcut = createKeyboardEvent({ ctrlKey: true, shiftKey: true, key: 'k' })
    await runtime.handleShortcut(commandShortcut)
    expect(calls.openCommandDialog).toHaveBeenCalledWith('panel-1')

    commandDialog.visible = true
    await runtime.handleShortcut(createKeyboardEvent({ ctrlKey: true, shiftKey: true, key: 'k' }))
    expect(calls.focusCommandDialogInput).toHaveBeenCalledTimes(1)

    await runtime.handleShortcut(createKeyboardEvent({ ctrlKey: true, shiftKey: true, key: 'l' }))
    expect(workspace.replaceTerminalOutput).toHaveBeenCalledWith('panel-1', '')

    await runtime.handleShortcut(createKeyboardEvent({ ctrlKey: true, shiftKey: true, key: 'm' }))
    expect(workspace.ensureFileSessionForTerminalPanel).toHaveBeenCalledWith('panel-1')

    await runtime.handleShortcut(createKeyboardEvent({ key: 'Escape' }))
    expect(state.menu.visible).toBe(false)
    expect(state.termMenu.visible).toBe(false)
    expect(calls.closeSearchOverlay).toHaveBeenCalledTimes(1)
    expect(calls.closeCommandDialog).toHaveBeenCalledTimes(1)
    expect(calls.hideSuggestions).toHaveBeenCalled()
  })

  it('reuses the existing connection action when Enter is pressed on a disconnected SSH terminal', async () => {
    const panel = createPanel({
      status: 'closed',
      sshSession: {
        connectionId: 'ssh-old',
        host: '10.0.0.8',
        port: 22,
        username: 'ops',
        assetName: 'prod'
      }
    })
    const { calls, runtime } = createRuntime({ workspace: createWorkspace(panel) })
    const terminalHost = document.createElement('div')
    terminalHost.className = 'xterm-host'
    terminalHost.dataset.terminalSurface = 'workspace'
    const reconnect = createKeyboardEvent({ key: 'Enter', target: terminalHost })

    await runtime.handleShortcut(reconnect)
    await vi.waitFor(() => expect(calls.reconnectTerminalPanel).toHaveBeenCalledTimes(1))

    expect(reconnect.preventDefault).toHaveBeenCalledTimes(1)
    expect(reconnect.stopPropagation).toHaveBeenCalledTimes(1)
    expect(panel.sessionId).toBe('session-1')
    expect(panel.output).toBe('existing output')

    const activeEnter = createKeyboardEvent({ key: 'Enter', target: terminalHost })
    await runtime.handleShortcut(activeEnter)
    expect(activeEnter.preventDefault).not.toHaveBeenCalled()

    panel.sessionId = undefined
    panel.status = 'closed'
    let finishReconnect: (value: boolean) => void = () => {}
    calls.reconnectTerminalPanel.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishReconnect = resolve
        })
    )
    const firstRetry = createKeyboardEvent({ key: 'Enter', target: terminalHost })
    const duplicateRetry = createKeyboardEvent({ key: 'Enter', target: terminalHost })
    await runtime.handleShortcut(firstRetry)
    await runtime.handleShortcut(duplicateRetry)
    expect(calls.reconnectTerminalPanel).toHaveBeenCalledTimes(2)
    finishReconnect(false)
    await Promise.resolve()

    const localPanel = createPanel({ status: 'closed' })
    const localRuntime = createRuntime({ workspace: createWorkspace(localPanel) })
    const localEnter = createKeyboardEvent({ key: 'Enter', target: terminalHost })
    await localRuntime.runtime.handleShortcut(localEnter)
    expect(localEnter.preventDefault).not.toHaveBeenCalled()
    expect(localRuntime.calls.reconnectTerminalPanel).not.toHaveBeenCalled()
  })

  it('routes dashboard shortcuts without taking plain control keys from an active shell', async () => {
    const dashboard = createRuntime({ dashboardVisible: true })

    const assetsShortcut = createKeyboardEvent({ ctrlKey: true, key: 'b' })
    await dashboard.runtime.handleShortcut(assetsShortcut)
    expect(assetsShortcut.preventDefault).toHaveBeenCalledTimes(1)
    expect(assetsShortcut.stopPropagation).toHaveBeenCalledTimes(1)
    expect(dashboard.calls.openTerminalDashboardAssets).toHaveBeenCalledTimes(1)

    await dashboard.runtime.handleShortcut(createKeyboardEvent({ ctrlKey: true, key: ',' }))
    expect(dashboard.calls.openTerminalDashboardSettings).toHaveBeenCalledTimes(1)

    const dashboardControlE = createKeyboardEvent({ ctrlKey: true, key: 'e' })
    await dashboard.runtime.handleShortcut(dashboardControlE)
    expect(dashboardControlE.preventDefault).not.toHaveBeenCalled()
    expect(dashboard.calls.toggleTerminalDashboardLayout).not.toHaveBeenCalled()

    await dashboard.runtime.handleShortcut(createKeyboardEvent({ ctrlKey: true, shiftKey: true, key: 'k' }))
    expect(dashboard.calls.openTerminalDashboardInlineCommand).toHaveBeenCalledTimes(1)
    expect(dashboard.calls.openCommandDialog).not.toHaveBeenCalled()

    const shell = createRuntime()
    const shellControlB = createKeyboardEvent({ ctrlKey: true, key: 'b' })
    const shellControlE = createKeyboardEvent({ ctrlKey: true, key: 'e' })
    await shell.runtime.handleShortcut(shellControlB)
    await shell.runtime.handleShortcut(shellControlE)
    expect(shellControlB.preventDefault).not.toHaveBeenCalled()
    expect(shellControlE.preventDefault).not.toHaveBeenCalled()
    expect(shell.calls.openTerminalDashboardAssets).not.toHaveBeenCalled()
    expect(shell.calls.toggleTerminalDashboardLayout).not.toHaveBeenCalled()
  })

  it('keeps overflowing terminal tabs scrollable and scrolls the active tab into view', () => {
    const { runtime, state } = createRuntime()
    const tabs = document.createElement('div')
    const activeTab = document.createElement('div')
    activeTab.className = 'terminal-tab active'
    activeTab.scrollIntoView = vi.fn()
    tabs.appendChild(activeTab)
    Object.defineProperty(tabs, 'clientWidth', { configurable: true, value: 300 })
    Object.defineProperty(tabs, 'scrollWidth', { configurable: true, value: 920 })
    tabs.scrollLeft = 0
    tabs.scrollTo = vi.fn((options?: ScrollToOptions | number) => {
      tabs.scrollLeft = typeof options === 'number' ? options : Number(options?.left || 0)
    })
    Object.defineProperty(activeTab, 'offsetLeft', { configurable: true, value: 760 })
    Object.defineProperty(activeTab, 'offsetWidth', { configurable: true, value: 72 })
    state.terminalTabs.value = tabs

    runtime.updateTerminalTabScrollState()
    expect(state.terminalTabScrollState.canScrollLeft).toBe(false)
    expect(state.terminalTabScrollState.canScrollRight).toBe(true)

    runtime.scrollTerminalTabs('right')
    expect(tabs.scrollTo).toHaveBeenCalledWith({ left: 216, behavior: 'smooth' })
    expect(tabs.scrollLeft).toBe(216)
    expect(state.terminalTabScrollState.canScrollLeft).toBe(true)
    expect(state.terminalTabScrollState.canScrollRight).toBe(true)

    tabs.scrollLeft = 999
    runtime.updateTerminalTabScrollState()
    expect(tabs.scrollLeft).toBe(620)
    expect(state.terminalTabScrollState.canScrollRight).toBe(false)

    tabs.scrollLeft = 0
    runtime.scrollActiveTerminalTabIntoView()
    expect(tabs.scrollTo).toHaveBeenLastCalledWith({ left: 532, behavior: 'auto' })
  })

  it('focuses terminal panels after create, split, and reconnect actions', async () => {
    const workspace = createWorkspace(createPanel({ sessionId: 'source-session', status: 'running', cwd: '/work/local' }))
    const { calls, runtime, state } = createRuntime({ workspace })
    state.termMenu.panelId = 'panel-1'
    state.termMenu.visible = true

    await runtime.createTerminalFromMenu()
    expect(workspace.openLocalTerminalPanel).toHaveBeenCalledWith({ cwd: '/work/local' })
    expect(calls.focusPanel).toHaveBeenCalledWith('panel-2')

    state.termMenu.panelId = 'panel-1'
    runtime.splitFromTermMenu('right')
    await Promise.resolve()
    await Promise.resolve()
    expect(calls.focusPanel).toHaveBeenCalledWith('panel-3')
    expect(calls.startLocalTerminalForPanel).toHaveBeenCalledWith(expect.objectContaining({ id: 'panel-3' }))

    runtime.openTerminalMenu(createMouseEvent(), 'panel-1')
    await runtime.togglePanelConnection('panel-1')
    expect(calls.focusPanel).toHaveBeenCalledWith('panel-1')
    expect(calls.syncTerminalView).toHaveBeenCalledWith(workspace.panels[0])
  })

  it('opens local terminals from Ctrl+Shift+T without cloning SSH sessions implicitly', async () => {
    const workspace = createWorkspace(
      createPanel({
        sessionId: 'ssh-session',
        status: 'running',
        cwd: '/home/root',
        sshSession: { connectionId: 'ssh-1', host: 'example.com', port: 22, username: 'root', assetName: 'example.com' }
      })
    )
    const { runtime } = createRuntime({ workspace })
    const terminalHost = document.createElement('div')
    terminalHost.className = 'xterm-host'
    terminalHost.dataset.terminalSurface = 'workspace'

    const event = createKeyboardEvent({ ctrlKey: true, shiftKey: true, key: 'T', target: terminalHost })
    await runtime.handleShortcut(event)
    await Promise.resolve()

    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(event.stopPropagation).toHaveBeenCalledTimes(1)
    expect(workspace.openLocalTerminalPanel).toHaveBeenCalledWith({})
    expect(workspace.panels.at(-1)).toMatchObject({
      id: 'panel-2',
      sessionId: 'session-2',
      status: 'running'
    })
  })

  it('closes the current panel with the default shortcut and respects a custom binding', async () => {
    const workspace = createWorkspace()
    const { runtime } = createRuntime({ workspace })
    const terminalHost = document.createElement('div')
    terminalHost.className = 'xterm-host'
    terminalHost.dataset.terminalSurface = 'workspace'

    const defaultShortcut = createKeyboardEvent({ ctrlKey: true, shiftKey: true, key: 'W', target: terminalHost })
    await runtime.handleShortcut(defaultShortcut)
    expect(workspace.closePanel).toHaveBeenCalledWith('panel-1')
    expect(defaultShortcut.preventDefault).toHaveBeenCalledTimes(1)

    vi.mocked(workspace.closePanel).mockClear()
    workspace.settingsShortcuts = [{ id: 'closeCurrentPanel', action: '关闭当前面板', shortcut: 'Ctrl+Alt+W' }]
    const oldDefault = createKeyboardEvent({ ctrlKey: true, shiftKey: true, key: 'W', target: terminalHost })
    await runtime.handleShortcut(oldDefault)
    expect(workspace.closePanel).not.toHaveBeenCalled()
    expect(oldDefault.preventDefault).not.toHaveBeenCalled()
  })

  it('forks SSH from the terminal context menu while preserving relay metadata', async () => {
    const workspace = createWorkspace(
      createPanel({
        title: 'relay-source',
        sessionId: 'ssh-session',
        status: 'running',
        cwd: '/home/ops',
        sshSession: {
          connectionId: 'ssh-source',
          host: '10.8.0.6',
          port: 2222,
          username: 'ops',
          assetId: 'asset-relay',
          assetName: 'relay-source',
          jumpHostId: 'jump-asset',
          needProxy: true,
          proxyName: 'relay-proxy'
        }
      })
    )
    vi.mocked(workspace.canForkSshPanel).mockImplementation((panelId: string) =>
      Boolean(workspace.panels.find((panel) => panel.id === panelId)?.sshSession?.connectionId)
    )
    vi.mocked(workspace.forkSshPanel).mockImplementation((panelId: string) => {
      const source = workspace.panels.find((panel) => panel.id === panelId)
      if (!source?.sshSession?.connectionId) return null
      const fork = createPanel({
        id: `panel-${workspace.panels.length + 1}`,
        title: `${source.title} fork`,
        cwd: source.cwd,
        sshSession: {
          ...source.sshSession,
          connectionId: undefined,
          sourcePanelId: source.id,
          forkFromConnectionId: source.sshSession.connectionId
        }
      })
      workspace.panels.push(fork)
      workspace.selectPanelForLifecycle(fork.id)
      return fork
    })
    const { calls, runtime, state } = createRuntime({ workspace })
    state.termMenu.panelId = 'panel-1'
    state.termMenu.visible = true

    await runtime.forkFromTermMenu()
    await Promise.resolve()

    expect(calls.startSshTerminalForPanel).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'panel-2',
        title: 'relay-source fork',
        sshSession: expect.objectContaining({
          host: '10.8.0.6',
          jumpHostId: 'jump-asset',
          needProxy: true,
          proxyName: 'relay-proxy',
          forkFromConnectionId: 'ssh-source'
        })
      })
    )
    expect(state.termMenu.visible).toBe(false)
    expect(calls.focusPanel).toHaveBeenCalledWith('panel-2')
    expect(workspace.selectedContexts).toEqual([{
      id: 'asset-relay',
      kind: 'hosts',
      label: 'relay-source',
      detail: '10.8.0.6',
      assetId: 'asset-relay',
      connectionId: undefined,
      host: '10.8.0.6',
      port: 2222,
      username: 'ops',
      assetName: 'relay-source'
    }])
  })

  it('forks SSH from Ctrl+Shift+Y when the active terminal is forkable', async () => {
    const workspace = createWorkspace(
      createPanel({
        title: 'ssh-source',
        sessionId: 'ssh-session',
        status: 'running',
        sshSession: {
          connectionId: 'ssh-source',
          host: 'example.com',
          port: 22,
          username: 'root',
          assetName: 'example.com'
        }
      })
    )
    vi.mocked(workspace.canForkSshPanel).mockImplementation((panelId: string) =>
      Boolean(workspace.panels.find((panel) => panel.id === panelId)?.sshSession?.connectionId)
    )
    vi.mocked(workspace.forkSshPanel).mockImplementation((panelId: string) => {
      const source = workspace.panels.find((panel) => panel.id === panelId)
      if (!source?.sshSession?.connectionId) return null
      const fork = createPanel({
        id: `panel-${workspace.panels.length + 1}`,
        title: `${source.title} fork`,
        sshSession: {
          ...source.sshSession,
          connectionId: undefined,
          sourcePanelId: source.id,
          forkFromConnectionId: source.sshSession.connectionId
        }
      })
      workspace.panels.push(fork)
      workspace.selectPanelForLifecycle(fork.id)
      return fork
    })
    const { calls, runtime } = createRuntime({ workspace })
    const terminalHost = document.createElement('div')
    terminalHost.className = 'xterm-host'
    terminalHost.dataset.terminalSurface = 'workspace'

    const event = createKeyboardEvent({ ctrlKey: true, shiftKey: true, key: 'Y', target: terminalHost })
    await runtime.handleShortcut(event)
    await Promise.resolve()

    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(event.stopPropagation).toHaveBeenCalledTimes(1)
    expect(calls.startSshTerminalForPanel).toHaveBeenCalledWith(expect.objectContaining({ id: 'panel-2' }))
  })
})

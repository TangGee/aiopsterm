import { createTerminalWorkspaceRecoveryRuntime } from './terminalWorkspaceRecoveryRuntime'
import { computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import { useTerminalControlSurface, type TerminalControlSurfaceView } from '@/composables/useTerminalControlSurface'
import { useWorkspaceStore, type TerminalPanel } from '@/stores/workspace'
import { isMainWorkspaceSurfaceVisible } from '@/config/navigation'
import { settingsLanguageOptions } from '@/config/settings'
import { copyTextToClipboard } from '@/services/app/clipboardRuntime'
import { controlClient } from '@/services/app/controlClient'
import { writeRendererRuntimeLog } from '@/services/app/runtimeLogClient'
import {
  managedAiSessionTerminalSwitchTelemetry,
  type ManagedAiSessionTerminalSwitchTrace
} from '@/services/ai/managedAiSessionTerminalSwitchTelemetry'
import { terminalClient } from '@/services/terminal/terminalClient'
import {
  terminalPanelSwitchTelemetry,
  type TerminalPanelSwitchTrace
} from '@/services/terminal/terminalPanelSwitchTelemetry'
import { createTerminalWorkspaceCommandRuntime, createTerminalWorkspaceCommandState } from '@/services/terminal/terminalWorkspaceCommandRuntime'
import { createTerminalWorkspaceContextRuntime } from '@/services/terminal/terminalWorkspaceContextRuntime'
import { createTerminalWorkspaceLayoutRuntime } from '@/services/terminal/terminalWorkspaceLayoutRuntime'
import { createTerminalWorkspaceSessionRuntime } from '@/services/terminal/terminalWorkspaceSessionRuntime'
import { createTerminalWorkspaceShellRuntime, createTerminalWorkspaceShellState } from '@/services/terminal/terminalWorkspaceShellRuntime'
import { createTerminalWorkspaceViewRuntime } from '@/services/terminal/terminalWorkspaceViewRuntime'
import { createTerminalWorkspaceZmodemShellRuntime } from '@/services/terminal/terminalWorkspaceZmodemShellRuntime'
import { isTerminalWorkspacePanel, terminalLifecycleErrorNotice } from '@/services/terminal/terminalPanelRuntime'
import { isThreadedTerminalHost, setThreadedTerminalDataConsumedSink } from '@/services/terminal/threadedTerminalRuntime'
import { useI18n } from '@/i18n'
import type { TerminalStressQueueSample } from '@/services/terminal/terminalStressHarness'
import type { TerminalDataEvent } from '@shared/contracts/terminalSessions'
import { shouldUseTerminalDebugLogs, shouldUseTerminalStressHarness } from '@shared/runtimeSwitches'
import { registerUiFocusScope } from '@/services/app/uiFocusCoordinator'
import {
  BUNDLED_KNOWLEDGE_DOCS_TARGET_DIR,
  BUNDLED_KNOWLEDGE_GUIDE_INDEX_REL_PATH
} from '@shared/knowledgeBaseGuide'

type TerminalDataPerfSummary = {
  chunks: number
  bytes: number
  firstAt: number
  lastAt: number
  appendMs: number
  zmodemMs: number
  maxAppendMs: number
  maxZmodemMs: number
  maxChunkBytes: number
  zmodemChunks: number
}

type TerminalHistoryBatch = {
  data: string
  bytes: number
}

type TerminalIngressBatch = {
  data: string
  bytes: number
  chunks: number
  zmodemMs: number
  dueAt: number
}

type TerminalThreadedDirectIngress = {
  sessionId: string
  panel: TerminalPanel
  bytes: number
}

  let activeTerminalWorkspaceRuntimeToken: symbol | null = null

const terminalDataSummaryDebugIntervalMs = 1000
const terminalDataSummaryFormalIntervalMs = 10_000
const terminalDataSummaryDebugChunkThreshold = 50
const terminalDataSummaryFormalChunkThreshold = 1000
const terminalDataSummaryDebugByteThreshold = 1024 * 1024
const terminalDataSummaryFormalByteThreshold = 8 * 1024 * 1024
const terminalDataSlowThresholdMs = 16
const terminalHistoryFlushMs = 500
const terminalHistoryMaxBatchBytes = 256 * 1024
const terminalHistoryFlushPanelsPerSlice = 2
const terminalHistoryVisibleMirrorTailBytes = 128 * 1024
const terminalHistoryBackgroundMirrorTailBytes = 32 * 1024
const terminalThreadedVisibleMirrorTailBytes = 32 * 1024
const terminalThreadedBackgroundMirrorTailBytes = 8 * 1024
const terminalThreadedHistoryFlushMs = 1000
const terminalIngressActiveFlushMs = 8
const terminalIngressVisibleFlushMs = 16
const terminalIngressBackgroundFlushMs = 64
const terminalIngressMaxBatchBytes = 64 * 1024
const terminalIngressFlushPanelsPerSlice = 8
const workspaceIdleCleanupScanIntervalMs = 60_000

const terminalTextEncoder = new TextEncoder()
const terminalTextDecoder = new TextDecoder()
const nowMs = () => globalThis.performance?.now?.() ?? Date.now()
const textByteLength = (value: string) => {
  let bytes = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4
      index += 1
    } else bytes += 3
  }
  return bytes
}
const detachText = (value: string) => (value ? terminalTextDecoder.decode(terminalTextEncoder.encode(value)) : '')
const tailTextByBytes = (value: string, maxBytes: number) => {
  if (!value) return ''
  if (textByteLength(value) <= maxBytes) return detachText(value)
  let start = Math.max(0, value.length - maxBytes)
  while (start < value.length && textByteLength(value.slice(start)) > maxBytes) {
    start += Math.max(1, Math.floor((value.length - start) / 4))
  }
  const nextLine = value.indexOf('\n', start)
  return detachText(value.slice(nextLine >= 0 && nextLine + 1 < value.length ? nextLine + 1 : start))
}

export const shouldFocusNewActiveTerminal = (previousIds: string, nextIds: string, activePanelId: string) => {
  if (!activePanelId) return false
  const previous = new Set(previousIds.split('|').filter(Boolean))
  const next = new Set(nextIds.split('|').filter(Boolean))
  return next.has(activePanelId) && !previous.has(activePanelId)
}

export const useTerminalWorkspaceContainerRuntime = () => {
  const workspace = useWorkspaceStore()
  const { locale, t } = useI18n()
  const runtimeToken = Symbol('terminal-workspace-runtime')
  const shellState = createTerminalWorkspaceShellState()
  const {
    aiButtonPanelId,
    aiButtonPosition,
    menu,
    renameText,
    renameInput,
    renamingId,
    termMenu,
    terminalGrid,
    terminalTabs,
    terminalTabScrollState
  } = shellState
  const commandState = createTerminalWorkspaceCommandState()
  const {
    activeSuggestion,
    aiSuggestLoading,
    command,
    commandDialog,
    commandDialogInput,
    commandDialogRef,
    commandLineInput,
    commandLinePanelId,
    globalCommand,
    globalCommandInput,
    globalInputVisible,
    hasAiSuggestion,
    search,
    searchMatchCount,
    searchMatchIndex,
    searchOverlayInput,
    searchOverlayPanelId,
    suggestionItems,
    suggestionPanel,
    suggestionPosition,
    suggestionSelectionMode
  } = commandState
  let offData: (() => void) | null = null
  let offLifecycle: (() => void) | null = null
  let offExit: (() => void) | null = null
  let offControlRequest: (() => void) | null = null
  let terminalRuntimeMounted = false
  let workspaceIdleCleanupTimer: number | null = null
  let uninstallTerminalStressHarness: (() => void) | null = null
  let unregisterTerminalFocusScope: (() => void) | null = null
  const terminalDataPerf = new Map<string, TerminalDataPerfSummary>()
  const terminalHistoryBatches = new Map<string, TerminalHistoryBatch>()
  const terminalIngressBatches = new Map<string, TerminalIngressBatch>()
  let terminalHistoryFlushTimer: number | null = null
  let terminalHistoryFlushDueAt = 0
  let terminalIngressFlushTimer: number | null = null
  let terminalIngressFlushDueAt = 0
  const terminalDebugLogs = shouldUseTerminalDebugLogs()
  const terminalDataSummaryIntervalMs = terminalDebugLogs ? terminalDataSummaryDebugIntervalMs : terminalDataSummaryFormalIntervalMs
  const terminalDataSummaryChunkThreshold = terminalDebugLogs ? terminalDataSummaryDebugChunkThreshold : terminalDataSummaryFormalChunkThreshold
  const terminalDataSummaryByteThreshold = terminalDebugLogs ? terminalDataSummaryDebugByteThreshold : terminalDataSummaryFormalByteThreshold
  const terminalWorkspaceVisible = computed(() => isMainWorkspaceSurfaceVisible(workspace.mode, workspace.activeCenterSurface))

  const logTerminalDataSummary = (sessionId: string, summary: TerminalDataPerfSummary, reason: string) => {
    if (!terminalDebugLogs) return
    writeRendererRuntimeLog('debug', 'renderer.terminal-data.summary', {
      sessionId,
      reason,
      chunks: summary.chunks,
      bytes: summary.bytes,
      durationMs: Math.max(0, Math.round(summary.lastAt - summary.firstAt)),
      appendMs: Math.round(summary.appendMs * 10) / 10,
      zmodemMs: Math.round(summary.zmodemMs * 10) / 10,
      maxAppendMs: Math.round(summary.maxAppendMs * 10) / 10,
      maxZmodemMs: Math.round(summary.maxZmodemMs * 10) / 10,
      maxChunkBytes: summary.maxChunkBytes,
      zmodemChunks: summary.zmodemChunks
    })
  }

  const flushTerminalDataPerf = (sessionId: string, reason: string) => {
    const summary = terminalDataPerf.get(sessionId)
    if (!summary) return
    logTerminalDataSummary(sessionId, summary, reason)
    terminalDataPerf.delete(sessionId)
  }

  const flushTerminalHistoryBatch = (sessionId: string) => {
    const batch = terminalHistoryBatches.get(sessionId)
    if (!batch) return
    terminalHistoryBatches.delete(sessionId)
    if (!batch.data) return
    const panel = workspace.panels.find((item) => item.id === sessionId || item.sessionId === sessionId)
    if (!panel || !isTerminalWorkspacePanel(panel)) return
    const maxBytes = terminalHistoryMirrorTailBytesForPanel(panel)
    workspace.replaceTerminalOutput(panel.id, tailTextByBytes(`${panel.output || ''}${batch.data}`, maxBytes))
  }

  const flushTerminalHistoryBatches = () => {
    terminalHistoryFlushTimer = null
    terminalHistoryFlushDueAt = 0
    Array.from(terminalHistoryBatches.keys())
      .slice(0, terminalHistoryFlushPanelsPerSlice)
      .forEach(flushTerminalHistoryBatch)
    if (terminalHistoryBatches.size) scheduleTerminalHistoryFlush()
  }

  const scheduleTerminalHistoryFlush = (delayMs = terminalHistoryFlushMs) => {
    const dueAt = nowMs() + delayMs
    if (terminalHistoryFlushTimer !== null) {
      if (dueAt >= terminalHistoryFlushDueAt) return
      window.clearTimeout(terminalHistoryFlushTimer)
    }
    terminalHistoryFlushDueAt = dueAt
    terminalHistoryFlushTimer = window.setTimeout(flushTerminalHistoryBatches, Math.max(0, dueAt - nowMs()))
  }

  const appendTerminalHistoryBatched = (sessionId: string, data: string, options: { flushMs?: number } = {}) => {
    if (!data) return
    const bytes = textByteLength(data)
    const panel = workspace.panels.find((item) => item.id === sessionId || item.sessionId === sessionId)
    const maxBytes = terminalHistoryMirrorTailBytesForPanel(panel)
    const existing = terminalHistoryBatches.get(sessionId)
    const batch = existing || { data: '', bytes: 0 }
    batch.data += data
    batch.bytes += bytes
    if (batch.bytes > maxBytes) {
      batch.data = tailTextByBytes(batch.data, maxBytes)
      batch.bytes = textByteLength(batch.data)
    }
    terminalHistoryBatches.set(sessionId, batch)
    if (batch.bytes >= terminalHistoryMaxBatchBytes) {
      flushTerminalHistoryBatch(sessionId)
      return
    }
    scheduleTerminalHistoryFlush(options.flushMs)
  }

  const sampleTerminalQueues = (): TerminalStressQueueSample => {
    const ingress = Array.from(terminalIngressBatches.values())
    const history = Array.from(terminalHistoryBatches.values())
    return {
      at: nowMs(),
      ingressPanels: terminalIngressBatches.size,
      ingressBytes: ingress.reduce((total, batch) => total + batch.bytes, 0),
      ingressChunks: ingress.reduce((total, batch) => total + batch.chunks, 0),
      historyPanels: terminalHistoryBatches.size,
      historyBytes: history.reduce((total, batch) => total + batch.bytes, 0)
    }
  }

  const terminalIngressDelayForPanel = (panel?: TerminalPanel | null) => {
    if (!panel) return terminalIngressVisibleFlushMs
    if (panel.id === workspace.activePanelId) return terminalIngressActiveFlushMs
    if (visibleTerminalPanels.value.some((item) => item.id === panel.id)) return terminalIngressVisibleFlushMs
    return terminalIngressBackgroundFlushMs
  }

  const applyTerminalDataBatch = (sessionId: string, data: string) => {
    if (!data) return 0
    const appendStartedAt = nowMs()
    const panel = workspace.panels.find((item) => item.id === sessionId || item.sessionId === sessionId)
    const handledLive = panel ? writeLiveTerminalData(panel.id, sessionId, data) : false
    if (handledLive) {
      appendTerminalHistoryBatched(sessionId, data)
    } else {
      workspace.appendTerminalOutput(sessionId, data)
      if (panel) syncTerminalView(panel)
    }
    return nowMs() - appendStartedAt
  }

  const flushTerminalIngressBatch = (sessionId: string) => {
    const batch = terminalIngressBatches.get(sessionId)
    if (!batch) return
    terminalIngressBatches.delete(sessionId)
    const appendMs = applyTerminalDataBatch(sessionId, batch.data)
    recordTerminalDataPerf(sessionId, {
      bytes: batch.bytes,
      appendMs,
      zmodemMs: batch.zmodemMs,
      handledByZmodem: false
    })
  }

  const scheduleTerminalIngressFlush = () => {
    if (!terminalIngressBatches.size) return
    const now = nowMs()
    const nextDueAt = Math.min(...Array.from(terminalIngressBatches.values()).map((batch) => batch.dueAt))
    if (terminalIngressFlushTimer !== null) {
      if (nextDueAt >= terminalIngressFlushDueAt) return
      window.clearTimeout(terminalIngressFlushTimer)
    }
    terminalIngressFlushDueAt = nextDueAt
    terminalIngressFlushTimer = window.setTimeout(flushTerminalIngressBatches, Math.max(0, nextDueAt - now))
  }

  const flushTerminalIngressBatches = () => {
    terminalIngressFlushTimer = null
    terminalIngressFlushDueAt = 0
    const now = nowMs()
    const dueSessionIds = Array.from(terminalIngressBatches.entries())
      .filter(([, batch]) => batch.dueAt <= now)
      .sort((a, b) => a[1].dueAt - b[1].dueAt)
      .slice(0, terminalIngressFlushPanelsPerSlice)
      .map(([sessionId]) => sessionId)
    dueSessionIds.forEach(flushTerminalIngressBatch)
    scheduleTerminalIngressFlush()
  }

  const queueTerminalIngressData = (sessionId: string, data: string, zmodemMs: number) => {
    if (!data) return
    const bytes = textByteLength(data)
    const existing = terminalIngressBatches.get(sessionId)
    const panel = workspace.panels.find((item) => item.id === sessionId || item.sessionId === sessionId)
    const dueAt = nowMs() + terminalIngressDelayForPanel(panel)
    const batch = existing || { data: '', bytes: 0, chunks: 0, zmodemMs: 0, dueAt }
    batch.data += data
    batch.bytes += bytes
    batch.chunks += 1
    batch.zmodemMs += zmodemMs
    batch.dueAt = Math.min(batch.dueAt, dueAt)
    terminalIngressBatches.set(sessionId, batch)
    if (batch.bytes >= terminalIngressMaxBatchBytes) {
      flushTerminalIngressBatch(sessionId)
      return
    }
    scheduleTerminalIngressFlush()
  }

  const recordTerminalDataPerf = (
    sessionId: string,
    metrics: { bytes: number; appendMs: number; zmodemMs: number; handledByZmodem: boolean }
  ) => {
    const now = nowMs()
    const existing = terminalDataPerf.get(sessionId)
    const summary =
      existing ||
      {
        chunks: 0,
        bytes: 0,
        firstAt: now,
        lastAt: now,
        appendMs: 0,
        zmodemMs: 0,
        maxAppendMs: 0,
        maxZmodemMs: 0,
        maxChunkBytes: 0,
        zmodemChunks: 0
      }
    summary.chunks += 1
    summary.bytes += metrics.bytes
    summary.lastAt = now
    summary.appendMs += metrics.appendMs
    summary.zmodemMs += metrics.zmodemMs
    summary.maxAppendMs = Math.max(summary.maxAppendMs, metrics.appendMs)
    summary.maxZmodemMs = Math.max(summary.maxZmodemMs, metrics.zmodemMs)
    summary.maxChunkBytes = Math.max(summary.maxChunkBytes, metrics.bytes)
    if (metrics.handledByZmodem) summary.zmodemChunks += 1
    terminalDataPerf.set(sessionId, summary)
    if (terminalDebugLogs && (metrics.appendMs >= terminalDataSlowThresholdMs || metrics.zmodemMs >= terminalDataSlowThresholdMs)) {
      writeRendererRuntimeLog('warn', 'renderer.terminal-data.slow-handle', {
        sessionId,
        bytes: metrics.bytes,
        appendMs: Math.round(metrics.appendMs * 10) / 10,
        zmodemMs: Math.round(metrics.zmodemMs * 10) / 10,
        handledByZmodem: metrics.handledByZmodem
      })
    }
    if (
      summary.lastAt - summary.firstAt >= terminalDataSummaryIntervalMs ||
      summary.chunks >= terminalDataSummaryChunkThreshold ||
      summary.bytes >= terminalDataSummaryByteThreshold
    ) {
      flushTerminalDataPerf(
        sessionId,
        summary.bytes >= terminalDataSummaryByteThreshold
          ? 'byte-threshold'
          : summary.chunks >= terminalDataSummaryChunkThreshold
            ? 'chunk-threshold'
            : 'interval'
      )
    }
  }
  const isWelcomePlaceholderPanel = (panel?: TerminalPanel | null) =>
    Boolean(
      panel &&
        panel.id === 'panel-main' &&
        isTerminalWorkspacePanel(panel) &&
        panel.title === '欢迎' &&
        !panel.sessionId &&
        !panel.output &&
        !panel.outputSegments.length &&
        !panel.sshSession &&
        panel.status === 'ready' &&
        !panel.split &&
        !panel.splitGroupId
    )
  const layoutEffects = {
    focusActivePanel: () => focusActivePanel(),
    refitAfterLayoutChange: () => refitAfterLayoutChange()
  }
  const {
    activeTerminalPanel,
    connectedTerminalPanels,
    handlePaneDragEnter,
    handlePaneDragLeave,
    handlePaneDragOver,
    handlePaneDrop,
    handleTabBarDragLeave,
    handleTabBarDragOver,
    handleTabBarDrop,
    handleTabDragEnd,
    handleTabDragEnter,
    handleTabDragLeave,
    handleTabDragOver,
    handleTabDragStart,
    handleTabDrop,
    paneDragOverPanelId,
    showTerminalDashboard,
    splitLayoutItems,
    tabBarDragOver,
    tabDragOverPanelId,
    terminalGridClasses,
    visibleTerminalPanels,
    visibleTerminalTabPanels
  } = createTerminalWorkspaceLayoutRuntime({
    workspace,
    isWelcomePlaceholderPanel,
    effects: layoutEffects
  })

  const {
    activeTerminalContextBar,
    panelNeedsAiAttention,
    pendingAiSessionsForPanel,
    terminalStatusLabel,
    terminalTabMeta,
    terminalTabProgressStyle,
    terminalTabShowsState,
    terminalTabStateClass,
    terminalTabStateLabel,
    terminalTabTooltip
  } = createTerminalWorkspaceContextRuntime({
    workspace,
    activeTerminalPanel,
    isWelcomePlaceholderPanel,
    t
  })
  const openAiSessionsFromContextBar = () => {
    workspace.setActiveModule('aiSessions')
    workspace.setLeftPanelOpen(true)
  }
  const openPendingAiSessionFromContextBar = () => {
    const panel = activeTerminalPanel.value
    const session = panel ? pendingAiSessionsForPanel(panel)[0] : null
    if (session) workspace.setSelectedManagedAiSession(`${session.source}:${session.id}`)
    openAiSessionsFromContextBar()
  }
  const refreshAiSessionsFromContextBar = async () => {
    const refreshed = await workspace.refreshManagedAiSessions()
    if (!refreshed && !workspace.managedAiSessionsError) workspace.setTopNotice(t('terminal.context.refreshFailed'))
  }
  const focusActiveTerminalFromContextBar = () => {
    const panel = activeTerminalPanel.value
    if (!panel || !isTerminalWorkspacePanel(panel)) return
    workspace.activatePanelSurface(panel.id, { cause: 'pointer' })
  }
  const copyActiveTerminalContext = async () => {
    const context = activeTerminalContextBar.value
    if (!context) return
    const copied = await copyTextToClipboard(context.text)
    workspace.setTopNotice(copied ? t('terminal.context.copied') : t('terminal.context.copyFailed'))
  }

  const terminalZmodemShellRuntime = createTerminalWorkspaceZmodemShellRuntime({
    getApi: () => window.aiops,
    appendData: (sessionId, data) => {
      workspace.appendTerminalOutput(sessionId, data)
      const panel = workspace.panels.find((item) => item.id === sessionId || item.sessionId === sessionId)
      if (panel) syncTerminalView(panel)
    },
    onNotice: (message) => workspace.setTopNotice(message)
  })
  const {
    cancelZmodemTransfer,
    formatZmodemBytes,
    handleTerminalData: handleTerminalZmodemData,
    isZmodemSessionActive,
    zmodemPercent,
    zmodemProgress
  } = terminalZmodemShellRuntime

  let writeXtermInput: (panelId: string, data: string) => void | Promise<void> = () => undefined

  const {
    activeView,
    applyTerminalSettingsToAll,
    applyTerminalSettingsToPanel,
    cancelPendingTerminalFocus,
    dispose: disposeTerminalViews,
    estimateTerminalCellSize,
    focusActivePanel,
    focusPanel,
    getTerminalElement,
    refitAfterLayoutChange,
    scheduleTerminalFit,
    scheduleVisibleTerminalFit,
    setTerminalKeyboardShortcutHandler,
    setTerminalElement,
    syncPanelViews,
    syncTerminalView,
    terminalSettingsSignature,
    terminalViewSize,
    terminalViews,
    terminalFontSizeForPanel,
    terminalOutputMirrorText,
    writeTerminalNotice,
    syncThreadedKeywordHighlight,
    syncThreadedTerminalPriorities,
    tryFocusPanel,
    updateFontSize,
    writeLiveTerminalData,
    updateSelectionButtonPosition,
    updateSuggestionsPosition
  } = createTerminalWorkspaceViewRuntime({
    workspace,
    visibleTerminalPanels,
    terminalWorkspaceVisible,
    aiButtonPanelId,
    aiButtonPosition,
    suggestionPanel,
    suggestionPosition,
    suggestionItems,
    aiSuggestLoading,
    writeXtermInput: (panelId, data) => writeXtermInput(panelId, data),
    shouldSuppressTerminalFocus: (panelId) =>
      searchOverlayPanelId.value === panelId ||
      commandLinePanelId.value === panelId ||
      (commandDialog.visible && commandDialog.panelId === panelId) ||
      globalInputVisible.value
  })

  watch(
    () =>
      Boolean(
        searchOverlayPanelId.value ||
        commandLinePanelId.value ||
        commandDialog.visible ||
        globalInputVisible.value
      ),
    (overlayVisible) => {
      if (overlayVisible) cancelPendingTerminalFocus()
    },
    { flush: 'sync' }
  )

  const threadedDirectIngressForEvent = (event: TerminalDataEvent): TerminalThreadedDirectIngress | null => {
    const data = event.data || ''
    if (!event.id || !data) return null
    const panel = workspace.panels.find((item) => item.id === event.id || item.sessionId === event.id)
    if (!panel || !isTerminalWorkspacePanel(panel)) return null
    const view = terminalViews.get(panel.id)
    if (!view || !isThreadedTerminalHost(view.terminal)) return null
    return {
      sessionId: panel.sessionId || panel.id,
      panel,
      bytes: textByteLength(data)
    }
  }

  const terminalSessionRuntime = createTerminalWorkspaceSessionRuntime({
    workspace,
    terminalViewSize,
    afterDomUpdate: () => nextTick()
  })
  const {
    disconnectTerminalPanel,
    reconnectTerminalPanel,
    startLocalTerminalForPanel,
    startSshTerminalForPanel
  } = terminalSessionRuntime
  writeXtermInput = terminalSessionRuntime.writeXtermInput

  const {
    applyGeneratedCommand,
    applySuggestion,
    approveSecurityPrompt,
    cancelSecurityPrompt,
    clearSearchFromButton,
    closeCommandDialog,
    closeCommandLine,
    closeSearchOverlay,
    commandDialogStyle,
    commandLineStyle,
    enterSuggestionSelection,
    findNext,
    findPrevious,
    focusCommandDialogInput,
    getCommandDialogInput,
    hideCommandDialogForActivePanel,
    hideSuggestions,
    moveSuggestion,
    openCommandDialog,
    openCommandDialogFromTabMenu,
    openCommandDialogFromTermMenu,
    openCommandLineFromMenu,
    openSearchOverlay,
    resizeCommandDialogInput,
    sendCommand,
    sendGlobalCommand,
    submitCommandDialog,
    toggleGlobalInput,
    triggerAiSuggestion,
    updateSuggestions
  } = createTerminalWorkspaceCommandRuntime({
    workspace,
    state: commandState,
    menu,
    termMenu,
    aiButtonPanelId,
    activeView,
    estimateTerminalCellSize,
    focusActivePanel: () => focusPanel(workspace.activePanelId, 'overlay-close'),
    focusPanel: (panelId) => focusPanel(panelId, 'overlay-close'),
    getTerminalElement,
    syncTerminalView,
    terminalViews,
    updateSuggestionsPosition
  })

  const openTerminalDashboardChat = () => {
    workspace.setRightPanelOpen(true)
  }

  const openTerminalDashboardAssets = () => {
    workspace.openAssetManagement()
  }

  const openTerminalDashboardSettings = () => {
    workspace.setWorkspaceMode('terminal')
    workspace.setActiveModule('settings')
    workspace.setRightPanelOpen(false)
    workspace.setActiveSettingsSection('general')
  }

  const selectTerminalDashboardLanguage = async (event: Event) => {
    const select = event.currentTarget as HTMLSelectElement
    const previousLanguage = workspace.config.language
    const saved = await workspace.updateLanguage(select.value)
    if (!saved) select.value = previousLanguage
  }

  const openTerminalDashboardInlineCommand = async () => {
    const panel = await workspace.openLocalTerminalPanel()
    if (!panel) return
    await nextTick()
    await openCommandDialog(panel.id)
  }

  const toggleTerminalDashboardLayout = () => workspace.toggleMode()

  const openKnowledgeBaseDocumentation = async () => {
    workspace.setWorkspaceMode('terminal')
    workspace.setLeftPanelOpen(true)
    workspace.setRightPanelOpen(false)
    workspace.setActiveModule('knowledge')
    const panel = workspace.openKnowledgeFile(BUNDLED_KNOWLEDGE_GUIDE_INDEX_REL_PATH)
    if (!panel) {
      workspace.setTopNotice(t('terminal.dashboard.gettingStartedUnavailable'))
      return
    }
    workspace.setKnowledgeBrowserState({
      expandedKeys: [...new Set([...workspace.kbExpandedKeys, BUNDLED_KNOWLEDGE_DOCS_TARGET_DIR])],
      selectedKeys: [BUNDLED_KNOWLEDGE_GUIDE_INDEX_REL_PATH]
    })
  }

  const {
    activatePanel,
    activatePanelFromPointer,
    canForkTerminalMenuPanel,
    canForkSelected,
    chatSelectionToAi,
    clearTerminal,
    cloneSelected,
    closeAllTabsFromMenu,
    closeOtherTabsFromMenu,
    closeSelected,
    closeTab,
    closeTerminalFromMenu,
    closeTerminalMenusFromDocument,
    connectionActionLabel,
    connectionActionShortcut,
    copySelection,
    createTerminalFromMenu,
    decreaseFontFromMenu,
    finishRename,
    cancelRename,
    forkFromTermMenu,
    forkSelected,
    handleRenameKeydown,
    handleShortcut,
    handleTerminalContextMenu,
    handleTerminalMouseDown,
    handleTerminalMouseUp,
    handleTerminalWheel,
    handleTerminalKeyboardShortcut,
    increaseFontFromMenu,
    isTerminalMenuPanel,
    openFileManagerFromMenu,
    openMenu,
    panelById,
    pasteClipboard,
    renameSelected,
    scrollActiveTerminalTabIntoView,
    scrollTerminalTabs,
    splitFromTermMenu,
    splitSelected,
    startRename,
    togglePanelConnection,
    toggleTabConnectionFromMenu,
    updateTerminalTabScrollState,
    unsplitFromTermMenu,
    unsplitSelected
  } = createTerminalWorkspaceShellRuntime({
    workspace,
    state: shellState,
    terminalViews,
    terminalWorkspaceVisible,
    terminalDashboardVisible: showTerminalDashboard,
    openTerminalDashboardAssets,
    openTerminalDashboardSettings,
    openTerminalDashboardInlineCommand,
    toggleTerminalDashboardLayout,
    searchOverlayPanelId,
    commandDialog,
    closeCommandDialog,
    closeSearchOverlay,
    disconnectTerminalPanel,
    findNext,
    findPrevious,
    focusActivePanel,
    focusCommandDialogInput,
    focusPanel,
    getCommandDialogInput,
    clearSearchFromButton,
    hideSuggestions,
    openCommandDialog,
    openSearchOverlay,
    reconnectTerminalPanel,
    refitAfterLayoutChange,
    scheduleVisibleTerminalFit,
    startLocalTerminalForPanel,
    startSshTerminalForPanel,
    syncTerminalView,
    terminalFontSizeForPanel,
    updateFontSize,
    updateSelectionButtonPosition
  }, {
    afterDomUpdate: () => nextTick()
  })
  setTerminalKeyboardShortcutHandler(handleTerminalKeyboardShortcut)

  const terminalControlSurface = useTerminalControlSurface({
    workspace,
    terminalViews: terminalViews as unknown as Map<string, TerminalControlSurfaceView>,
    visibleTerminalPanels,
    isWelcomePlaceholderPanel,
    terminalViewSize,
    startLocalTerminalForPanel,
    startSshTerminalForPanel,
    disconnectTerminalPanel,
    scheduleVisibleTerminalFit,
    focusTerminalPanel: focusPanel
  })
  const controlFlashingPanelIds = terminalControlSurface.controlFlashingPanelIds
  const handleControlRequest = terminalControlSurface.handleControlRequest

  const terminalHistoryMirrorTailBytesForPanel = (panel?: TerminalPanel | null) => {
    if (!panel || !isTerminalWorkspacePanel(panel)) return terminalHistoryBackgroundMirrorTailBytes
    const view = terminalViews.get(panel.id)
    const threaded = Boolean(view && isThreadedTerminalHost(view.terminal))
    if (panel.id === workspace.activePanelId) return threaded ? terminalThreadedVisibleMirrorTailBytes : terminalHistoryVisibleMirrorTailBytes
    if (visibleTerminalPanels.value.some((item) => item.id === panel.id)) return threaded ? terminalThreadedVisibleMirrorTailBytes : terminalHistoryVisibleMirrorTailBytes
    return threaded ? terminalThreadedBackgroundMirrorTailBytes : terminalHistoryBackgroundMirrorTailBytes
  }

  const handleTerminalData = (event: TerminalDataEvent) => {
    if (event.data) workspace.touchPanelActivity(event.id)
    const threaded = threadedDirectIngressForEvent(event)
    if (threaded) {
      // threaded 直通路径不经过下方的 ZMODEM sentry,必须在写入终端前用廉价的
      // magic/活跃判断把 rz/sz 数据流让给 ZMODEM,否则二进制帧会作为文本喷进终端。
      if (isZmodemSessionActive(event.id) || (event.data && event.data.includes('**\x18B'))) {
        const zmodemStartedAt = nowMs()
        const handledByZmodem = handleTerminalZmodemData(event)
        const zmodemMs = nowMs() - zmodemStartedAt
        if (handledByZmodem) {
          terminalClient.ackTerminalData()?.(event.id, threaded.bytes)
          recordTerminalDataPerf(threaded.sessionId, {
            bytes: threaded.bytes,
            appendMs: 0,
            zmodemMs,
            handledByZmodem
          })
          return
        }
      }
      const appendStartedAt = nowMs()
      const handledLive = writeLiveTerminalData(threaded.panel.id, threaded.sessionId, event.data, event.preserveHistory)
      const appendMs = nowMs() - appendStartedAt
      if (handledLive) {
        appendTerminalHistoryBatched(threaded.sessionId, event.data, {
          flushMs: terminalThreadedHistoryFlushMs
        })
        recordTerminalDataPerf(threaded.sessionId, {
          bytes: threaded.bytes,
          appendMs,
          zmodemMs: 0,
          handledByZmodem: false
        })
        return
      }
    }
    const zmodemStartedAt = nowMs()
    const handledByZmodem = handleTerminalZmodemData(event)
    const zmodemMs = nowMs() - zmodemStartedAt
    // 非 threaded 消费发生在 UI 线程,收到即视为消费,立刻回执背压 ack。
    terminalClient.ackTerminalData()?.(event.id, textByteLength(event.data || ''))
    if (handledByZmodem) {
      recordTerminalDataPerf(event.id, {
        bytes: textByteLength(event.data || ''),
        appendMs: 0,
        zmodemMs,
        handledByZmodem
      })
      return
    }
    const panel = event.preserveHistory ? workspace.panels.find((item) => item.sessionId === event.id) : undefined
    const view = panel ? terminalViews.get(panel.id) : undefined
    const data = view && event.preserveHistory
      ? '\r\n'.repeat(view.terminal.rows) + '\x1b[H' + event.data
      : event.data
    queueTerminalIngressData(event.id, data, zmodemMs)
  }

  const flushAllTerminalIngressBatches = () => {
    Array.from(terminalIngressBatches.keys()).forEach(flushTerminalIngressBatch)
  }

  const flushAllTerminalHistoryBatches = () => {
    Array.from(terminalHistoryBatches.keys()).forEach(flushTerminalHistoryBatch)
  }

  const handleActiveShortcut = (event: KeyboardEvent) => {
    if (activeTerminalWorkspaceRuntimeToken !== runtimeToken) return
    void handleShortcut(event)
  }

  const handleWorkspaceActivity = () => {
    workspace.touchActivePanelActivity()
  }

  const runAutomaticIdleCleanup = () => {
    if (!workspace.config.workspaceIdleCleanup?.enabled) return
    void workspace.closeIdlePanels()
  }

  const recoveryRuntime = createTerminalWorkspaceRecoveryRuntime({
    workspace,
    beforeRestore: () => disposeTerminalViews(),
    afterDomUpdate: async () => { await nextTick(); syncPanelViews() },
    start: (panel) => panel.sshSession ? startSshTerminalForPanel(panel) : startLocalTerminalForPanel(panel),
    readHistory: async (panel) => {
      const terminal = terminalViews.get(panel.id)?.terminal
      if (!terminal) return panel.output
      if (isThreadedTerminalHost(terminal)) return (await terminal.readScreen(1000, true)).text
      const buffer = terminal.buffer.normal
      if (!buffer) return panel.output
      const lines: string[] = []
      for (let row = Math.max(0, buffer.length - 1000); row < buffer.length; row++) {
        lines.push(buffer.getLine(row)?.translateToString(true) || '')
      }
      return lines.join('\n').replace(/\s+$/g, '')
    }
  })
  let recoveryTimer: number | undefined
  let recoveryDebounce: number | undefined
  const saveRecoveryOnLeave = () => { void recoveryRuntime.save() }
  watch(() => workspace.panels.map((panel) => `${panel.id}:${panel.sessionId || ''}:${panel.title}:${panel.cwd}:${panel.splitGroupId || ''}:${panel.splitOrder || 0}`).join('|') + workspace.activePanelId + workspace.terminalSettings.restoreTerminalTabs, () => {
    window.clearTimeout(recoveryDebounce)
    recoveryDebounce = window.setTimeout(() => { void recoveryRuntime.save() }, 1000)
  })

  onMounted(() => {
    void recoveryRuntime.restore()
    recoveryTimer = window.setInterval(() => { void recoveryRuntime.save() }, 5000)
    window.addEventListener('pagehide', saveRecoveryOnLeave)
    terminalRuntimeMounted = true
    activeTerminalWorkspaceRuntimeToken = runtimeToken
    workspace.initializePanelActivity()
    workspaceIdleCleanupTimer = window.setInterval(runAutomaticIdleCleanup, workspaceIdleCleanupScanIntervalMs)
    unregisterTerminalFocusScope = registerUiFocusScope({
      id: 'workspace-terminal',
      root: () => document.querySelector<HTMLElement>('.terminal-workspace'),
      isActive: () => terminalWorkspaceVisible.value,
      focusPrimary: () => {
        const panel = workspace.panels.find((item) => item.id === workspace.activePanelId)
        if (panel && isTerminalWorkspacePanel(panel)) {
          return tryFocusPanel(panel.id, 'navigation')
        }
        const activePane = document.querySelector<HTMLElement>('.terminal-workspace .terminal-pane.active')
        const editable = activePane?.querySelector<HTMLElement>(
          'textarea:not([disabled]), input:not([disabled]), [contenteditable="true"], .monaco-editor textarea'
        )
        if (editable) {
          editable.focus({ preventScroll: true })
          return true
        }
        if (activePane) {
          activePane.tabIndex = -1
          activePane.focus({ preventScroll: true })
          return true
        }
        return false
      },
      isPrimaryFocused: () => {
        const activePane = document.querySelector<HTMLElement>('.terminal-workspace .terminal-pane.active')
        const activeElement = document.activeElement
        return Boolean(activePane && activeElement && activePane.contains(activeElement))
      }
    })
    offData = terminalClient.onTerminalData()?.(handleTerminalData) || null
    setThreadedTerminalDataConsumedSink((sessionId, bytes) => {
      terminalClient.ackTerminalData()?.(sessionId, bytes)
    })
    offLifecycle = terminalClient.onTerminalLifecycle()?.((event) => {
      const panel = workspace.applyTerminalLifecycle(event)
      if (panel) applyTerminalSettingsToPanel(panel.id)
      if (panel && event.stage === 'error') writeTerminalNotice(panel.id, terminalLifecycleErrorNotice(event))
    }) || null
    offExit = terminalClient.onTerminalExit()?.((event) => {
      // Event callbacks cross contextBridge; never return a reactive panel proxy.
      workspace.applyTerminalExit(event)
    }) || null
    offControlRequest = controlClient.onControlRequest()?.(handleControlRequest) || null
    document.addEventListener('click', closeTerminalMenusFromDocument)
    window.addEventListener('keydown', handleActiveShortcut, true)
    window.addEventListener('resize', updateTerminalTabScrollState)
    nextTick(() => {
      updateTerminalTabScrollState()
      scrollActiveTerminalTabIntoView()
    })
    if (shouldUseTerminalStressHarness()) {
      void import('@/services/terminal/terminalStressHarness').then(({ installTerminalStressHarness }) => {
        if (!terminalRuntimeMounted) return
        uninstallTerminalStressHarness?.()
        uninstallTerminalStressHarness = installTerminalStressHarness({
          workspace,
          visibleTerminalPanels,
          terminalViews,
          getTerminalElement,
          syncPanelViews,
          syncTerminalView,
          scheduleVisibleTerminalFit,
          startLocalTerminalForPanel,
          queueTerminalIngressData,
          flushTerminalIngressBatch,
          flushAllTerminalIngressBatches,
          flushAllTerminalHistoryBatches,
          appendTerminalHistoryBatched,
          sampleQueues: sampleTerminalQueues
        })
      }).catch((error) => {
        writeRendererRuntimeLog('error', 'renderer.terminal-stress.install-failed', {
          message: error instanceof Error ? error.message : String(error)
        })
      })
    }
  })

  onUnmounted(() => {
    window.clearInterval(recoveryTimer)
    window.clearTimeout(recoveryDebounce)
    window.removeEventListener('pagehide', saveRecoveryOnLeave)
    recoveryRuntime.dispose()
    if (workspaceIdleCleanupTimer !== null) window.clearInterval(workspaceIdleCleanupTimer)
    workspaceIdleCleanupTimer = null
    setThreadedTerminalDataConsumedSink(null)
    terminalRuntimeMounted = false
    unregisterTerminalFocusScope?.()
    unregisterTerminalFocusScope = null
    uninstallTerminalStressHarness?.()
    uninstallTerminalStressHarness = null
    offData?.()
    offLifecycle?.()
    offExit?.()
    offControlRequest?.()
    terminalDataPerf.forEach((_summary, sessionId) => flushTerminalDataPerf(sessionId, 'runtime-unmounted'))
    terminalControlSurface.dispose()
    terminalZmodemShellRuntime.dispose()
    disposeTerminalViews()
    document.removeEventListener('click', closeTerminalMenusFromDocument)
    window.removeEventListener('keydown', handleActiveShortcut, true)
    window.removeEventListener('resize', updateTerminalTabScrollState)
    if (activeTerminalWorkspaceRuntimeToken === runtimeToken) activeTerminalWorkspaceRuntimeToken = null
    if (terminalIngressFlushTimer !== null) {
      window.clearTimeout(terminalIngressFlushTimer)
      terminalIngressFlushTimer = null
      terminalIngressFlushDueAt = 0
    }
    terminalIngressBatches.clear()
    if (terminalHistoryFlushTimer !== null) {
      window.clearTimeout(terminalHistoryFlushTimer)
      terminalHistoryFlushTimer = null
      terminalHistoryFlushDueAt = 0
    }
    flushTerminalHistoryBatches()
  })

  watch(
    () =>
      workspace.panels
        .filter((panel) => isTerminalWorkspacePanel(panel))
        .map((panel) => `${panel.id}:${panel.title}`)
        .join('|') + `${workspace.extensionSettings.highlightStatus}|${JSON.stringify(workspace.keywordHighlightSettings)}`,
    () => {
      nextTick(() => {
        syncThreadedKeywordHighlight()
        workspace.panels
          .filter((panel) => isTerminalWorkspacePanel(panel))
          .forEach((panel) => {
            const view = terminalViews.get(panel.id)
            if (view && isThreadedTerminalHost(view.terminal)) return
            syncTerminalView(panel)
          })
      })
    }
  )

  watch(
    () => workspace.panels.map((panel) => panel.id).join('|'),
    (nextIds, previousIds) => {
      syncPanelViews()
      const panelId = workspace.activePanelId
      if (!shouldFocusNewActiveTerminal(previousIds, nextIds, panelId)) return
      nextTick(() => focusPanel(panelId))
    }
  )

  watch(
    terminalSettingsSignature,
    applyTerminalSettingsToAll
  )

  watch(
    () => splitLayoutItems.value.map(({ panel, style }) => `${panel.id}:${panel.splitGroupId || ''}:${panel.split || ''}:${JSON.stringify(style)}`).join('|'),
    () => {
      refitAfterLayoutChange()
    },
    { flush: 'post' }
  )

  const nextAnimationFrame = () => new Promise<void>((resolve) => {
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => resolve())
      return
    }
    window.setTimeout(resolve, 0)
  })

  const finishManagedAiTerminalFrame = (
    panelId: string,
    trace: ManagedAiSessionTerminalSwitchTrace,
    fields: Record<string, unknown>
  ) => {
    if (workspace.activePanelId !== panelId || !terminalWorkspaceVisible.value) {
      managedAiSessionTerminalSwitchTelemetry.superseded(trace, {
        targetPanelId: panelId,
        activePanelId: workspace.activePanelId,
        terminalWorkspaceVisible: terminalWorkspaceVisible.value,
        outcome: 'target-changed-after-ui-frame'
      })
      return
    }
    if (fields.hostConnected !== true || (fields.threaded === true && fields.surfaceAttached !== true)) {
      managedAiSessionTerminalSwitchTelemetry.terminalFrameTimeout(
        trace,
        new Error('Managed AI terminal surface was not connected after frame readiness.'),
        { ...fields, targetPanelId: panelId, outcome: 'terminal-surface-unavailable' }
      )
      return
    }
    managedAiSessionTerminalSwitchTelemetry.terminalFrameReady(trace, fields)
  }

  const reportManagedAiTerminalFrame = async (
    panelId: string,
    trace: ManagedAiSessionTerminalSwitchTrace,
    baselineFrameSeq: number,
    surfaceWasAttached: boolean
  ) => {
    try {
      await nextAnimationFrame()
      const view = terminalViews.get(panelId)
      if (!view) throw new Error('Managed AI terminal view was not created after activation.')
      const host = view.openedElement
      if (isThreadedTerminalHost(view.terminal)) {
        const beforeWait = view.terminal.debugInfo()
        if (surfaceWasAttached && beforeWait.surfaceAttached && host?.isConnected) {
          finishManagedAiTerminalFrame(panelId, trace, {
            terminalRenderer: 'threaded',
            terminalFrameReused: true,
            threaded: true,
            surfaceWasAttached,
            surfaceAttached: beforeWait.surfaceAttached,
            hostConnected: true,
            hostWidth: host.clientWidth,
            hostHeight: host.clientHeight,
            frameSeq: beforeWait.lastFrameSeq
          })
          return
        }
        const frame = await view.terminal.waitForNextRenderFrame(baselineFrameSeq, 2000)
        const afterWait = view.terminal.debugInfo()
        finishManagedAiTerminalFrame(panelId, trace, {
          terminalRenderer: 'threaded',
          terminalFrameReused: false,
          threaded: true,
          surfaceWasAttached,
          surfaceAttached: afterWait.surfaceAttached,
          hostConnected: Boolean(host?.isConnected),
          hostWidth: host?.clientWidth || 0,
          hostHeight: host?.clientHeight || 0,
          frameSeq: frame.seq,
          frameMs: frame.frameMs,
          paintedRows: frame.paintedRows
        })
        return
      }
      await nextAnimationFrame()
      finishManagedAiTerminalFrame(panelId, trace, {
        terminalRenderer: 'legacy-xterm',
        terminalFrameReused: false,
        threaded: false,
        hostConnected: Boolean(host?.isConnected),
        hostWidth: host?.clientWidth || 0,
        hostHeight: host?.clientHeight || 0
      })
    } catch (error) {
      if (workspace.activePanelId !== panelId || !terminalWorkspaceVisible.value) {
        managedAiSessionTerminalSwitchTelemetry.superseded(trace, {
          targetPanelId: panelId,
          activePanelId: workspace.activePanelId,
          terminalWorkspaceVisible: terminalWorkspaceVisible.value,
          outcome: 'target-changed-before-terminal-frame'
        })
        return
      }
      managedAiSessionTerminalSwitchTelemetry.terminalFrameTimeout(trace, error, {
        targetPanelId: panelId
      })
    }
  }

  const reportTerminalPanelSwitchFrame = async (
    panelId: string,
    trace: TerminalPanelSwitchTrace,
    baselineFrameSeq: number,
    surfaceWasAttached: boolean
  ) => {
    try {
      const frameWaitStartedAt = nowMs()
      await nextAnimationFrame()
      const view = terminalViews.get(panelId)
      if (!view) throw new Error('Terminal view was not created after panel activation.')
      const host = view.openedElement
      if (!isThreadedTerminalHost(view.terminal)) {
        terminalPanelSwitchTelemetry.completed(trace, {
          terminalRenderer: 'legacy-xterm',
          hostConnected: Boolean(host?.isConnected),
          focused: Boolean(host?.contains(document.activeElement)),
          frameWaitMs: Math.max(0, Math.round((nowMs() - frameWaitStartedAt) * 10) / 10)
        })
        return
      }
      let frame = view.terminal.debugInfo()
      if (!frame.surfaceAttached || frame.lastFrameSeq <= baselineFrameSeq) {
        await view.terminal.waitForNextRenderFrame(baselineFrameSeq, 2000)
        frame = view.terminal.debugInfo()
      }
      if (!frame.surfaceAttached || !host?.isConnected) {
        throw new Error('Threaded terminal surface was not connected after panel activation.')
      }
      terminalPanelSwitchTelemetry.completed(trace, {
        terminalRenderer: 'threaded',
        surfaceReused: surfaceWasAttached,
        frameAdvanced: frame.lastFrameSeq > baselineFrameSeq,
        surfaceWasAttached,
        surfaceAttached: frame.surfaceAttached,
        hostConnected: true,
        hostWidth: host.clientWidth,
        hostHeight: host.clientHeight,
        focused: host.contains(document.activeElement),
        frameSeq: frame.lastFrameSeq,
        frameWaitMs: Math.max(0, Math.round((nowMs() - frameWaitStartedAt) * 10) / 10)
      })
    } catch (error) {
      terminalPanelSwitchTelemetry.failed(trace, error, {
        activePanelId: workspace.activePanelId,
        targetActive: workspace.activePanelId === panelId
      })
    }
  }

  watch(
    () => workspace.activePanelId,
    (panelId, previousPanelId) => {
      const panelSwitchTrace = terminalPanelSwitchTelemetry.activeTraceForPanel(panelId)
      workspace.touchPanelActivity(panelId)
      const switchTrace = managedAiSessionTerminalSwitchTelemetry.activeTraceForPanel(panelId)
      const existingView = terminalViews.get(panelId)
      const existingThreadedInfo = existingView && isThreadedTerminalHost(existingView.terminal)
        ? existingView.terminal.debugInfo()
        : null
      if (panelSwitchTrace) {
        terminalPanelSwitchTelemetry.stage(panelSwitchTrace, 'renderer.terminal-panel-switch.state-committed', {
          previousPanelId,
          surfaceWasAttached: existingThreadedInfo?.surfaceAttached,
          baselineFrameSeq: existingThreadedInfo?.lastFrameSeq || 0
        })
      }
      if (previousPanelId && previousPanelId !== panelId && workspace.panels.some((panel) => panel.id === previousPanelId)) {
        terminalControlSurface.recordLastActiveControlPanel(previousPanelId)
      }
      hideCommandDialogForActivePanel(panelId)
      nextTick(() => {
        scrollActiveTerminalTabIntoView()
        visibleTerminalPanels.value.filter((panel) => isTerminalWorkspacePanel(panel)).forEach((panel) => syncTerminalView(panel))
        if (panelSwitchTrace) {
          void reportTerminalPanelSwitchFrame(
            panelId,
            panelSwitchTrace,
            existingThreadedInfo?.lastFrameSeq || 0,
            Boolean(existingThreadedInfo?.surfaceAttached)
          )
        }
        if (switchTrace) {
          void reportManagedAiTerminalFrame(
            panelId,
            switchTrace,
            existingThreadedInfo?.lastFrameSeq || 0,
            Boolean(existingThreadedInfo?.surfaceAttached)
          )
        }
      })
    }
  )

  watch(
    () => visibleTerminalTabPanels.value.map((panel) => panel.id).join('|'),
    () => {
      nextTick(() => {
        updateTerminalTabScrollState()
        scrollActiveTerminalTabIntoView()
      })
    },
    { flush: 'post' }
  )

  watch(
    terminalWorkspaceVisible,
    (visible) => {
      syncThreadedTerminalPriorities()
      if (!visible) return
      nextTick(() => {
        void syncPanelViews()
        scheduleVisibleTerminalFit({ frames: 4, forceGeometry: true })
      })
    },
    { flush: 'post' }
  )

  return {
    activeSuggestion,
    activeTerminalContextBar,
    activatePanel,
    activatePanelFromPointer,
    handleWorkspaceActivity,
    aiButtonPanelId,
    aiButtonPosition,
    aiSuggestLoading,
    applyGeneratedCommand,
    applySuggestion,
    approveSecurityPrompt,
    canForkTerminalMenuPanel,
    canForkSelected,
    cancelSecurityPrompt,
    cancelZmodemTransfer,
    chatSelectionToAi,
    clearSearchFromButton,
    clearTerminal,
    cloneSelected,
    closeAllTabsFromMenu,
    closeCommandDialog,
    closeCommandLine,
    closeOtherTabsFromMenu,
    closeSearchOverlay,
    closeSelected,
    closeTab,
    closeTerminalFromMenu,
    command,
    commandDialog,
    commandDialogInput,
    commandDialogRef,
    commandDialogStyle,
    commandLineInput,
    commandLinePanelId,
    commandLineStyle,
    connectedTerminalPanels,
    connectionActionLabel,
    connectionActionShortcut,
    controlFlashingPanelIds,
    copyActiveTerminalContext,
    copySelection,
    createTerminalFromMenu,
    decreaseFontFromMenu,
    enterSuggestionSelection,
    findNext,
    findPrevious,
    finishRename,
    cancelRename,
    forkFromTermMenu,
    forkSelected,
    formatZmodemBytes,
    focusActiveTerminalFromContextBar,
    globalCommand,
    globalCommandInput,
    globalInputVisible,
    handleRenameKeydown,
    handlePaneDragEnter,
    handlePaneDragLeave,
    handlePaneDragOver,
    handlePaneDrop,
    handleTabBarDragLeave,
    handleTabBarDragOver,
    handleTabBarDrop,
    handleTabDragEnd,
    handleTabDragEnter,
    handleTabDragLeave,
    handleTabDragOver,
    handleTabDragStart,
    handleTabDrop,
    handleTerminalContextMenu,
    handleTerminalMouseDown,
    handleTerminalMouseUp,
    handleTerminalWheel,
    hasAiSuggestion,
    increaseFontFromMenu,
    isTerminalMenuPanel,
    menu,
    moveSuggestion,
    openAiSessionsFromContextBar,
    openPendingAiSessionFromContextBar,
    openCommandDialogFromTabMenu,
    openCommandDialogFromTermMenu,
    openCommandLineFromMenu,
    openFileManagerFromMenu,
    openMenu,
    openKnowledgeBaseDocumentation,
    openTerminalDashboardAssets,
    openTerminalDashboardChat,
    openTerminalDashboardInlineCommand,
    openTerminalDashboardSettings,
    openSearchOverlay,
    panelById,
    paneDragOverPanelId,
    panelNeedsAiAttention,
    pasteClipboard,
    refreshAiSessionsFromContextBar,
    renameSelected,
    renameText,
    renameInput,
    renamingId,
    resizeCommandDialogInput,
    search,
    searchMatchCount,
    searchMatchIndex,
    searchOverlayInput,
    searchOverlayPanelId,
    sendCommand,
    sendGlobalCommand,
    setTerminalElement,
    showTerminalDashboard,
    splitFromTermMenu,
    splitLayoutItems,
    splitSelected,
    startRename,
    submitCommandDialog,
    suggestionItems,
    suggestionPanel,
    suggestionPosition,
    suggestionSelectionMode,
    t,
    tabBarDragOver,
    tabDragOverPanelId,
    termMenu,
    terminalGrid,
    terminalGridClasses,
    terminalTabs,
    terminalTabScrollState,
    terminalOutputMirrorText,
    terminalStatusLabel,
    terminalTabMeta,
    terminalTabProgressStyle,
    terminalTabShowsState,
    terminalTabStateClass,
    terminalTabStateLabel,
    terminalTabTooltip,
    toggleGlobalInput,
    toggleTerminalDashboardLayout,
    togglePanelConnection,
    toggleTabConnectionFromMenu,
    scrollTerminalTabs,
    selectTerminalDashboardLanguage,
    settingsLanguageOptions,
    updateTerminalTabScrollState,
    triggerAiSuggestion,
    unsplitFromTermMenu,
    unsplitSelected,
    updateSuggestions,
    visibleTerminalTabPanels,
    workspace,
    zmodemPercent,
    zmodemProgress,
  }
}

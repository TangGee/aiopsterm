<template>
  <section
    class="terminal-workspace"
    data-ui-focus-scope="workspace-terminal"
    @pointerdown.capture="handleWorkspaceActivity"
    @keydown.capture="handleWorkspaceActivity"
    @input.capture="handleWorkspaceActivity"
    @scroll.capture="handleWorkspaceActivity"
    @wheel.capture="handleWorkspaceActivity"
  >
    <div
      class="terminal-tabs-frame"
      :class="{ 'drag-restore': tabBarDragOver, 'can-scroll-left': terminalTabScrollState.canScrollLeft, 'can-scroll-right': terminalTabScrollState.canScrollRight }"
      @dragover.prevent="handleTabBarDragOver"
      @dragleave="handleTabBarDragLeave"
      @drop.prevent="handleTabBarDrop"
    >
      <button
        v-if="terminalTabScrollState.canScrollLeft || terminalTabScrollState.canScrollRight"
        class="terminal-tabs-scroll left"
        :disabled="!terminalTabScrollState.canScrollLeft"
        :title="t('terminal.tabs.scrollLeft')"
        @click="scrollTerminalTabs('left')"
      >
        <ChevronLeft />
      </button>
      <div
        ref="terminalTabs"
        class="terminal-tabs"
        data-onboarding-id="main-workspace-tabs"
        @scroll="updateTerminalTabScrollState"
      >
        <div
          v-for="panel in visibleTerminalTabPanels"
          :key="panel.id"
          class="terminal-tab"
          :data-panel-id="panel.id"
          :data-terminal-session-id="panel.sessionId || ''"
          :class="{ active: panel.id === workspace.activePanelId, 'drag-over': tabDragOverPanelId === panel.id, 'ai-attention': panelNeedsAiAttention(panel), 'control-flash': controlFlashingPanelIds.includes(panel.id) }"
          :style="terminalTabProgressStyle(panel)"
          role="button"
          tabindex="0"
          :title="terminalTabTooltip(panel)"
          :draggable="panel.kind === 'terminal' || panel.kind === 'knowledge' || panel.kind === 'managed-ai-session' || panel.kind === 'project-file' || panel.kind === 'local-file'"
          @click="activatePanel(panel.id, 'pointer')"
          @keydown.enter.prevent="activatePanel(panel.id, 'keyboard')"
          @keydown.space.prevent="activatePanel(panel.id, 'keyboard')"
          @contextmenu.prevent="openMenu($event, panel.id)"
          @dragstart="handleTabDragStart($event, panel)"
          @dragenter.prevent.stop="handleTabDragEnter($event, panel)"
          @dragover.prevent.stop="handleTabDragOver($event, panel)"
          @dragleave="handleTabDragLeave(panel.id)"
          @drop.prevent.stop="handleTabDrop($event, panel)"
          @dragend="handleTabDragEnd"
        >
          <span
            class="terminal-tab-icon"
            :data-terminal-tab-kind="panel.kind === 'local-file' ? 'local-file' : panel.kind === 'project-file' ? 'project-file' : panel.kind === 'knowledge' ? 'knowledge' : panel.kind === 'managed-ai-session' ? 'managed-ai-session' : panel.sshSession ? 'ssh' : 'local'"
            aria-hidden="true"
          >
            <FileCode2 v-if="panel.kind === 'project-file' || panel.kind === 'local-file'" />
            <BookOpenText v-else-if="panel.kind === 'knowledge'" />
            <Bot v-else-if="panel.kind === 'managed-ai-session'" />
            <Server v-else-if="panel.sshSession" />
            <Terminal v-else />
          </span>
          <span
            class="terminal-tab-label"
            @dblclick.stop="startRename(panel.id, panel.title)"
          >
            <span class="terminal-tab-title">{{ panel.title }}</span>
          </span>
          <span
            v-if="terminalTabShowsState(panel)"
            class="terminal-tab-state"
            :class="terminalTabStateClass(panel)"
            :title="terminalTabStateLabel(panel)"
            aria-hidden="true"
          ></span>
          <span
            v-if="panel.terminalProgress?.value !== undefined"
            class="terminal-tab-progress-bar"
            aria-hidden="true"
          ></span>
          <button
            v-if="workspace.terminalSettings.showCloseButton"
            class="terminal-tab-close"
            title="关闭"
            @click.stop="closeTab(panel.id)"
            @mousedown.stop
            @dragstart.stop.prevent
          >
            <X />
          </button>
        </div>
      </div>
      <button
        v-if="terminalTabScrollState.canScrollLeft || terminalTabScrollState.canScrollRight"
        class="terminal-tabs-scroll right"
        :disabled="!terminalTabScrollState.canScrollRight"
        :title="t('terminal.tabs.scrollRight')"
        @click="scrollTerminalTabs('right')"
      >
        <ChevronRight />
      </button>
    </div>

    <Teleport to="body">
      <div v-if="renamingId" class="terminal-rename-backdrop" @mousedown.self="cancelRename">
        <form
          class="terminal-rename-dialog"
          role="dialog"
          aria-modal="true"
          :aria-label="t('terminal.tabs.rename')"
          data-terminal-focus-guard
          @submit.prevent="finishRename"
          @keydown="handleRenameKeydown"
        >
          <h3>{{ t('terminal.tabs.rename') }}</h3>
          <label>
            <span>{{ t('terminal.tabs.newTitle') }}</span>
            <input
              ref="renameInput"
              v-model="renameText"
              class="terminal-tab-rename-input"
              autocomplete="off"
              spellcheck="false"
            />
          </label>
          <p>{{ t('terminal.tabs.renameHint') }}</p>
          <footer>
            <button type="button" @click="cancelRename">{{ t('common.cancel') }}</button>
            <button type="submit" class="primary" :disabled="!renameText.trim()">{{ t('common.save') }}</button>
          </footer>
        </form>
      </div>
    </Teleport>

    <div
      v-if="menu.visible"
      class="tab-menu"
      :style="{ left: `${menu.x}px`, top: `${menu.y}px` }"
      @click.stop
    >
      <button @click="closeSelected">关闭</button>
      <button @click="closeOtherTabsFromMenu">关闭其他</button>
      <button @click="closeAllTabsFromMenu">关闭全部</button>
      <button @click="renameSelected">重命名</button>
      <button @click="cloneSelected">克隆</button>
      <button
        v-if="isTerminalMenuPanel"
        @click="toggleTabConnectionFromMenu"
      >
        {{ connectionActionLabel(panelById(menu.panelId)) }}
      </button>
      <button
        v-if="isTerminalMenuPanel"
        @click="openCommandDialogFromTabMenu"
      >
        AI 命令
      </button>
      <button
        v-if="canForkSelected"
        @click="forkSelected"
      >
        Fork SSH Channel
      </button>
      <button @click="splitSelected('right')">向右拆分</button>
      <button @click="splitSelected('below')">向下拆分</button>
      <button
        v-if="workspace.hasSplitState(menu.panelId)"
        @click="unsplitSelected"
      >
        取消拆分
      </button>
    </div>

    <div
      v-if="termMenu.visible"
      class="terminal-context-menu"
      :style="{ left: `${termMenu.x}px`, top: `${termMenu.y}px` }"
      @click.stop
    >
      <button @click="copySelection(termMenu.panelId)"><span>{{ t('terminal.context.copy') }}</span><kbd>Ctrl+Shift+C</kbd></button>
      <button @click="pasteClipboard(termMenu.panelId)"><span>{{ t('terminal.context.paste') }}</span><kbd>Ctrl+Shift+V</kbd></button>
      <button @click="openSearchOverlay(termMenu.panelId)"><span>{{ t('terminal.context.search') }}</span><kbd>Ctrl+Alt+F</kbd></button>
      <i />
      <button @click="togglePanelConnection(termMenu.panelId)">
        {{ connectionActionLabel(panelById(termMenu.panelId)) }}
        <kbd v-if="connectionActionShortcut(panelById(termMenu.panelId))">{{ connectionActionShortcut(panelById(termMenu.panelId)) }}</kbd>
      </button>
      <i />
      <button @click="openCommandDialogFromTermMenu"><span>{{ t('terminal.context.aiCommand') }}</span><kbd>Ctrl+Shift+K</kbd></button>
      <button @click="openCommandLineFromMenu"><span>{{ t('terminal.context.inputCommand') }}</span><kbd>Enter</kbd></button>
      <button @click="createTerminalFromMenu"><span>{{ t('terminal.context.newTerminal') }}</span><kbd>Ctrl+Shift+T</kbd></button>
      <button
        v-if="canForkTerminalMenuPanel"
        @click="forkFromTermMenu"
      >
        <span>Fork SSH</span><kbd>Ctrl+Shift+Y</kbd>
      </button>
      <button @click="closeTerminalFromMenu"><span>{{ t('terminal.context.closeTerminal') }}</span><kbd>Ctrl+Shift+W</kbd></button>
      <button @click="clearTerminal(termMenu.panelId)"><span>{{ t('terminal.context.clearScreen') }}</span><kbd>Ctrl+Shift+L</kbd></button>
      <i />
      <button @click="splitFromTermMenu('right')">{{ t('terminal.context.splitRight') }}</button>
      <button @click="splitFromTermMenu('below')">{{ t('terminal.context.splitDown') }}</button>
      <button
        v-if="workspace.hasSplitState(termMenu.panelId)"
        @click="unsplitFromTermMenu"
      >
        {{ t('terminal.context.unsplit') }}
      </button>
      <i />
      <button @click="toggleGlobalInput">{{ globalInputVisible ? t('terminal.context.globalInputOff') : t('terminal.context.globalInputOn') }}</button>
      <i />
      <button @click="openFileManagerFromMenu"><span>{{ t('terminal.context.fileManager') }}</span><kbd>Ctrl+Shift+M</kbd></button>
      <i />
      <button @click="increaseFontFromMenu"><span>{{ t('terminal.context.fontIncrease') }}</span><kbd>Ctrl+=</kbd></button>
      <button @click="decreaseFontFromMenu"><span>{{ t('terminal.context.fontDecrease') }}</span><kbd>Ctrl+-</kbd></button>
    </div>

    <div
      v-if="globalInputVisible"
      class="terminal-global-command"
      data-terminal-focus-guard
      @click.stop
      @mousedown.stop
    >
      <span><RadioTower /> Broadcast to {{ connectedTerminalPanels.length }} windows</span>
      <input
        ref="globalCommandInput"
        v-model="globalCommand"
        placeholder="Execute command to all windows"
        @keydown.enter.prevent.stop="sendGlobalCommand"
        @keydown.esc.prevent.stop="globalInputVisible = false"
      />
      <button
        title="关闭"
        @click="globalInputVisible = false"
      >
        <X />
      </button>
    </div>

    <div
      v-if="workspace.terminalSecurityPrompt"
      class="terminal-security-prompt"
    >
      <div>
        <strong>Security confirmation</strong>
        <span>{{ workspace.terminalSecurityPrompt.command }}</span>
        <small>{{ workspace.terminalSecurityPrompt.result.reason }} · {{ workspace.terminalSecurityPrompt.result.severity || 'unknown' }}</small>
      </div>
      <button
        class="settings-button primary"
        @click="approveSecurityPrompt"
      >
        Approve
      </button>
      <button
        class="settings-button"
        @click="cancelSecurityPrompt"
      >
        Cancel
      </button>
    </div>

    <div
      v-if="zmodemProgress.visible"
      class="terminal-zmodem-progress"
      :class="[zmodemProgress.type, zmodemProgress.status]"
    >
      <div>
        <strong>{{ zmodemProgress.type === 'upload' ? 'ZMODEM Upload' : 'ZMODEM Download' }}</strong>
        <span>{{ zmodemProgress.fileName || 'transfer' }}</span>
        <small>{{ zmodemProgress.message }} · {{ formatZmodemBytes(zmodemProgress.transferred) }} / {{ formatZmodemBytes(zmodemProgress.total) }}</small>
      </div>
      <progress
        :value="zmodemPercent"
        max="100"
      ></progress>
      <button
        title="取消传输"
        :disabled="zmodemProgress.status !== 'running'"
        @click="cancelZmodemTransfer"
      >
        <X />
      </button>
    </div>

    <div
      ref="terminalGrid"
      class="terminal-grid"
      :class="terminalGridClasses"
    >
      <div
        v-if="showTerminalDashboard"
        class="terminal-dashboard"
      >
        <div class="terminal-dashboard-icon"><Terminal /></div>
        <div class="terminal-dashboard-shortcuts">
          <div class="terminal-dashboard-language">
            <label for="terminal-dashboard-language">{{ t('settings.general.language') }}</label>
            <select
              id="terminal-dashboard-language"
              :value="workspace.config.language"
              :aria-label="t('settings.general.language')"
              @change="selectTerminalDashboardLanguage"
            >
              <option
                v-for="option in settingsLanguageOptions"
                :key="option.value"
                :value="option.value"
              >
                {{ option.labelKey ? t(option.labelKey) : option.label }}
              </option>
            </select>
          </div>
          <button type="button" @click="openTerminalDashboardChat">
            <span>{{ t('terminal.dashboard.chatWithAi') }}</span>
          </button>
          <button type="button" @click="openTerminalDashboardAssets">
            <span>{{ t('terminal.dashboard.assetList') }}</span><kbd>Ctrl</kbd><kbd>B</kbd>
          </button>
          <button type="button" @click="openTerminalDashboardSettings">
            <span>{{ t('terminal.dashboard.openSettings') }}</span><kbd>Ctrl</kbd><kbd>,</kbd>
          </button>
          <button type="button" @click="openTerminalDashboardInlineCommand">
            <span>{{ t('terminal.dashboard.inlineCommand') }}</span><kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>K</kbd>
          </button>
          <button type="button" @click="toggleTerminalDashboardLayout">
            <span>{{ t('terminal.dashboard.toggleLayout') }}</span>
          </button>
          <button type="button" @click="openKnowledgeBaseDocumentation">
            <span>{{ t('terminal.dashboard.gettingStarted') }}</span>
          </button>
        </div>
      </div>
      <template v-else>
      <div
        v-for="{ panel, style } in splitLayoutItems"
        :key="panel.id"
        class="terminal-pane"
        :class="{ active: panel.id === workspace.activePanelId, below: panel.split === 'below', 'knowledge-pane': panel.kind === 'knowledge', 'managed-ai-session-pane': panel.kind === 'managed-ai-session', 'project-file-pane': panel.kind === 'project-file' || panel.kind === 'local-file', 'with-pane-title': workspace.hasSplitState(panel.id), 'drag-over': paneDragOverPanelId === panel.id, 'ai-attention': panelNeedsAiAttention(panel), 'control-flash': controlFlashingPanelIds.includes(panel.id) }"
        :style="style"
        @click="activatePanelFromPointer($event, panel)"
        @dragenter.prevent="handlePaneDragEnter($event, panel)"
        @dragover.prevent="handlePaneDragOver($event, panel)"
        @dragleave="handlePaneDragLeave(panel.id)"
        @drop.prevent.stop="handlePaneDrop($event, panel)"
      >
        <KnowledgeCenterEditor
          v-if="panel.kind === 'knowledge' && panel.knowledge"
          :rel-path="panel.knowledge.relPath"
          :is-image="panel.knowledge.isImage"
          :start-line="panel.knowledge.startLine"
          :end-line="panel.knowledge.endLine"
          :jump-token="panel.knowledge.jumpToken"
          :anchor="panel.knowledge.anchor"
        />
        <ManagedAiSessionContentWorkspace
          v-else-if="panel.kind === 'managed-ai-session' && panel.managedAiSession"
          :source="panel.managedAiSession.source"
          :session-id="panel.managedAiSession.sessionId"
          :panel-title="panel.title"
          :view-state="panel.managedAiSession.contentView"
        />
        <ProjectFileEditor
          v-else-if="(panel.kind === 'project-file' && panel.projectFile) || (panel.kind === 'local-file' && panel.localFile)"
          :panel="panel"
        />
        <template v-else>
        <div
          v-if="searchOverlayPanelId === panel.id"
          class="terminal-search-overlay"
          data-terminal-focus-guard
          @click.stop
          @mousedown.stop
        >
          <div>
            <Search />
            <input
              ref="searchOverlayInput"
              v-model="search"
              placeholder="搜索终端输出"
              @keydown.enter.prevent.stop="findNext"
              @keydown.esc.prevent.stop="closeSearchOverlay"
            />
            <span v-if="search && searchMatchCount > 0">{{ searchMatchIndex }}/{{ searchMatchCount }}</span>
            <button
              v-if="search"
              title="清空"
              @click="clearSearchFromButton"
            >
              <X />
            </button>
          </div>
          <button
            title="上一个"
            :disabled="searchMatchCount === 0"
            @click="findPrevious"
          >
            <ChevronUp />
          </button>
          <button
            title="下一个"
            :disabled="searchMatchCount === 0"
            @click="findNext"
          >
            <ChevronDown />
          </button>
          <i />
          <button
            title="关闭"
            @click="closeSearchOverlay"
          >
            <X />
          </button>
        </div>
        <div
          v-if="commandDialog.visible && commandDialog.panelId === panel.id"
          ref="commandDialogRef"
          class="terminal-command-dialog"
          data-terminal-focus-guard
          :class="{ loading: commandDialog.loading }"
          :style="commandDialogStyle(panel.id)"
          tabindex="-1"
          @click.stop
          @mousedown.stop
          @keydown.esc.stop.prevent="closeCommandDialog"
        >
          <div class="command-dialog-card">
            <button
              class="command-dialog-close"
              title="关闭"
              @click="closeCommandDialog"
            >
              <X />
            </button>
            <textarea
              ref="commandDialogInput"
              v-model="commandDialog.instruction"
              rows="1"
              placeholder="描述要生成的命令"
              :disabled="commandDialog.loading"
              @input="resizeCommandDialogInput"
              @keydown.enter.prevent="submitCommandDialog"
            ></textarea>
            <footer>
              <span :class="{ visible: commandDialog.loading }">
                <LoaderCircle />
                生成中
              </span>
              <div>
                <select
                  v-model="commandDialog.modelName"
                  :disabled="commandDialog.loading || !workspace.terminalCommandModelOptions.length"
                >
                  <option
                    v-for="model in workspace.terminalCommandModelOptions"
                    :key="model"
                    :value="model"
                  >
                    {{ model }}
                  </option>
                </select>
                <small><kbd>Enter</kbd> 提交 · <kbd>Esc</kbd> 关闭</small>
              </div>
            </footer>
            <p v-if="commandDialog.error">{{ commandDialog.error }}</p>
            <div
              v-if="commandDialog.generatedCommand"
              class="generated-command-row"
            >
              <code>{{ commandDialog.generatedCommand }}</code>
              <button @click="applyGeneratedCommand(panel.id)">插入</button>
            </div>
          </div>
        </div>
        <div
          v-if="commandLinePanelId === panel.id"
          class="command-line floating"
          data-terminal-focus-guard
          :style="commandLineStyle(panel.id)"
          @click.stop
          @mousedown.stop
        >
          <span>$</span>
          <input
            ref="commandLineInput"
            v-model="command"
            placeholder="输入命令，Enter 发送"
            @focus="workspace.adoptFocusedPanel(panel.id)"
            @input="updateSuggestions(panel.id)"
            @keydown.right.prevent="enterSuggestionSelection"
            @keydown.down.prevent="moveSuggestion(1)"
            @keydown.up.prevent="moveSuggestion(-1)"
            @keydown.esc.prevent="closeCommandLine"
            @keydown.enter.prevent="sendCommand(panel)"
          />
        </div>
        <div
          v-if="workspace.hasSplitState(panel.id)"
          class="pane-title"
        >
          <span>{{ panel.title }}</span>
          <small>{{ panel.cwd }}</small>
        </div>
        <div
          :ref="(element) => setTerminalElement(panel.id, element)"
          class="xterm-host"
          data-terminal-surface="workspace"
          @contextmenu.prevent="handleTerminalContextMenu(panel.id, $event)"
          @mousedown="handleTerminalMouseDown(panel.id, $event)"
          @mouseup="handleTerminalMouseUp(panel.id, $event)"
          @wheel="handleTerminalWheel(panel.id, $event)"
        ></div>
        <pre
          :data-testid="`terminal-output-${panel.id}`"
          class="terminal-output-mirror"
          aria-hidden="true"
        >{{ terminalOutputMirrorText(panel) }}</pre>
        <button
          v-if="aiButtonPanelId === panel.id"
          class="terminal-chat-ai-button"
          :style="{ top: `${aiButtonPosition.top}px`, right: `${aiButtonPosition.right}px` }"
          @mousedown.prevent
          @click.stop="chatSelectionToAi(panel.id)"
        >
          <span>Chat to AI</span>
        </button>
        <div
          v-if="suggestionPanel.panelId === panel.id && (suggestionItems.length || aiSuggestLoading)"
          class="terminal-suggestions"
          :class="{ 'selection-mode': suggestionSelectionMode }"
          :style="{ left: `${suggestionPosition.left}px`, top: `${suggestionPosition.top}px` }"
        >
          <div class="suggestion-list">
            <div
              v-if="aiSuggestLoading"
              class="suggestion-item ai ai-loading-item"
            >
              <Sparkles class="ai-loading-icon" />
              <span>AI Thinking</span>
              <span class="ai-loading-dots" aria-hidden="true">
                <span class="dot"></span>
                <span class="dot"></span>
                <span class="dot"></span>
              </span>
            </div>
            <button
              v-for="(suggestion, index) in suggestionItems"
              :key="suggestion.command"
              class="suggestion-item"
              :class="{ active: index === activeSuggestion }"
              @mousedown.prevent="applySuggestion(suggestion.command)"
            >
              <Clock v-if="suggestion.source === 'history'" />
              <ListTree v-else-if="suggestion.source === 'base'" />
              <Sparkles v-else />
              <span>{{ suggestion.command }}</span>
              <small>{{ suggestion.explanation }}</small>
            </button>
          </div>
          <span
            v-if="suggestionSelectionMode && activeSuggestion >= 0"
            class="terminal-suggestion-arrow"
            :style="{ top: `${(activeSuggestion + (aiSuggestLoading ? 1 : 0)) * 30 + 3}px` }"
            title="Press Enter to complete command"
            aria-hidden="true"
          ></span>
          <div class="keyboard-hints">
            <span><kbd>esc</kbd> 关闭</span>
            <span v-if="!suggestionSelectionMode"><kbd>→</kbd> 选择</span>
            <span v-if="suggestionSelectionMode"><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
            <span v-if="suggestionSelectionMode && activeSuggestion >= 0"><kbd>↵</kbd> 确认</span>
            <span
              v-if="!suggestionSelectionMode && !aiSuggestLoading && !hasAiSuggestion"
              class="ai-trigger"
              @mouseenter="triggerAiSuggestion"
            ><Sparkles /> AI</span>
            <span
              v-if="!suggestionSelectionMode && aiSuggestLoading"
              class="ai-trigger ai-trigger-loading"
            >
              <Sparkles class="ai-loading-icon" />
              <span class="ai-loading-dots" aria-hidden="true">
                <span class="dot"></span>
                <span class="dot"></span>
                <span class="dot"></span>
              </span>
            </span>
          </div>
        </div>
        </template>
      </div>
      </template>
    </div>

    <TransferProgress v-if="workspace.activeModule === 'workspace'" />
  </section>
</template>

<script setup lang="ts">
import '@xterm/xterm/css/xterm.css'
import { BookOpenText, Bot, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clock, FileCode2, ListTree, LoaderCircle, RadioTower, Search, Server, Sparkles, Terminal, X } from 'lucide-vue-next'
import TransferProgress from '@/components/files/TransferProgress.vue'
import KnowledgeCenterEditor from '@/components/KnowledgeCenterEditor.vue'
import ManagedAiSessionContentWorkspace from '@/components/ManagedAiSessionContentWorkspace.vue'
import ProjectFileEditor from '@/components/files/ProjectFileEditor.vue'
import { useTerminalWorkspaceContainerRuntime } from '@/services/terminal/terminalWorkspaceContainerRuntime'

const {
  activeSuggestion,
  activatePanel,
  activatePanelFromPointer,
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
  handleWorkspaceActivity,
  hasAiSuggestion,
  increaseFontFromMenu,
  isTerminalMenuPanel,
  menu,
  moveSuggestion,
  openCommandDialogFromTabMenu,
  openCommandDialogFromTermMenu,
  openCommandLineFromMenu,
  openFileManagerFromMenu,
  openKnowledgeBaseDocumentation,
  openMenu,
  openTerminalDashboardAssets,
  openTerminalDashboardChat,
  openTerminalDashboardInlineCommand,
  openTerminalDashboardSettings,
  openSearchOverlay,
  panelById,
  paneDragOverPanelId,
  panelNeedsAiAttention,
  pasteClipboard,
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
} = useTerminalWorkspaceContainerRuntime()
</script>

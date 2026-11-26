import { describe, expect, it } from 'vitest'
import {
  isAgentHibernationConfigData,
  isAgentHookInstallOperationData,
  isAgentHookInstallerSnapshot,
  isExportMcpInstallOperationData,
  isExportMcpInstallerSnapshot,
  isAiAgentSessionSource,
  isManagedAiSessionBulkData,
  isManagedAiSessionContentDeleteData,
  isManagedAiSessionHibernateData,
  isManagedAiSessionMutationData,
  isManagedAiSessionSnapshot
} from '@/services/ai/managedAiBackendGuards'
import type { AgentHookInstallerSnapshot } from '@shared/contracts/agentHooks'
import type { ExportMcpInstallerSnapshot } from '@shared/contracts/exportMcp'
import type { AgentHibernationConfig, ManagedAiSessionRecord } from '@shared/contracts/managedAiSessions'

const session: ManagedAiSessionRecord = {
  id: 'session-1',
  source: 'codex',
  title: 'Deploy review',
  summary: 'Needs permission',
  state: 'needsInput',
  lastEvent: 'permission_request',
  lastActivityAt: 1781884800000,
  createdAt: 1781884700000,
  updatedAt: 1781884800000,
  requestKind: 'permission',
  decisionMode: 'local',
  sessionKind: 'main',
  restorable: true,
  waitTimeoutMs: 60000,
  toolName: 'shell',
  terminalSessionId: 'terminal-1',
  terminalProcessId: 1234,
  events: [
    {
      id: 'event-1',
      source: 'codex',
      event: 'permission_request',
      sessionId: 'session-1',
      title: 'Deploy review',
      summary: 'Approve command',
      receivedAt: 1781884800000,
      requestKind: 'permission',
      decisionMode: 'local',
      waitTimeoutMs: 60000,
      toolName: 'shell',
      sessionKind: 'main',
      restorable: true
    }
  ],
  decisions: [{ id: 'decision-1', kind: 'allow', createdAt: 1781884810000 }]
}

const snapshot = { sessions: [session] }

const hibernationConfig: AgentHibernationConfig = {
  enabled: true,
  idleSeconds: 300,
  maxLiveTerminals: 8,
  confirmationSeconds: 30
}

const hookSnapshot: AgentHookInstallerSnapshot = {
  installers: [
    {
      source: 'codex',
      label: 'Codex',
      binaryName: 'codex',
      launchCommand: 'codex',
      binaryPath: '/usr/local/bin/codex',
      configPath: '/home/unit/.codex/config.toml',
      configExists: true,
      installed: true,
      scriptPath: '/home/unit/.codex/hooks/aiopsterm.sh',
      warnings: []
    }
  ]
}

const exportMcpSnapshot: ExportMcpInstallerSnapshot = {
  bridge: {
    enabled: true,
    listening: true,
    tokenConfigured: true,
    socketPath: '/tmp/aiopsterm-external-codex.sock'
  },
  clients: [
    {
      serverId: 'hosts',
      source: 'codex',
      label: 'Codex',
      binaryName: 'codex',
      binaryPath: '/usr/local/bin/codex',
      configPath: '/home/unit/.codex/config.toml',
      configExists: true,
      installed: true,
      scriptPath: '/opt/aiopsterm/aiopsterm-external-codex-mcp.js',
      runtimePath: '/opt/aiopsterm/aiopsterm',
      serverName: 'aiopsterm_hosts',
      bridge: {
        enabled: true,
        listening: true,
        tokenConfigured: true,
        socketPath: '/tmp/aiopsterm-external-codex.sock'
      },
      warnings: []
    }
  ]
}

describe('managedAiBackendGuards', () => {
  it('accepts registered custom Agent source identifiers', () => {
    expect(isAiAgentSessionSource('custom:aider')).toBe(true)
    expect(isAiAgentSessionSource('custom:')).toBe(false)
    expect(isAiAgentSessionSource('custom:Aider')).toBe(false)
  })

  it('validates managed AI session snapshots and mutation envelopes', () => {
    expect(isManagedAiSessionSnapshot(snapshot)).toBe(true)
    expect(isManagedAiSessionSnapshot({ sessions: [{ ...session, source: 'unknown' }] })).toBe(false)
    expect(isManagedAiSessionSnapshot({ sessions: [{ ...session, sessionKind: 'sidequest' }] })).toBe(false)
    expect(isManagedAiSessionSnapshot({ sessions: [{ ...session, events: [{ ...session.events[0], waitTimeoutMs: 0 }] }] })).toBe(false)
    expect(isManagedAiSessionMutationData({ session, snapshot })).toBe(true)
    expect(isManagedAiSessionMutationData({ session: { ...session, decisions: [{ id: 'decision-1', kind: 'invalid', createdAt: 1 }] }, snapshot })).toBe(false)
    expect(isManagedAiSessionBulkData({ changed: 1, snapshot })).toBe(true)
    expect(isManagedAiSessionBulkData({ changed: '1', snapshot })).toBe(false)
  })

  it('validates hibernation config and hibernation mutation data', () => {
    expect(isAgentHibernationConfigData({ config: hibernationConfig })).toBe(true)
    expect(isAgentHibernationConfigData({ config: { ...hibernationConfig, idleSeconds: 0 } })).toBe(false)
    expect(isManagedAiSessionHibernateData({ session, snapshot, config: hibernationConfig })).toBe(true)
    expect(isManagedAiSessionHibernateData({ session, snapshot, config: { ...hibernationConfig, maxLiveTerminals: 0 } })).toBe(false)
  })

  it('validates managed AI content delete data', () => {
    expect(isManagedAiSessionContentDeleteData({ recordId: 'record-1', recordIds: ['record-1'], sourceRevision: 'revision-1' })).toBe(true)
    expect(isManagedAiSessionContentDeleteData({ recordId: '', recordIds: ['record-1'], sourceRevision: 'revision-1' })).toBe(false)
    expect(isManagedAiSessionContentDeleteData({ recordId: 'record-1', recordIds: [], sourceRevision: 'revision-1' })).toBe(false)
    expect(isManagedAiSessionContentDeleteData({ recordId: 'record-1', recordIds: ['record-1'], sourceRevision: '' })).toBe(false)
  })

  it('validates Agent Hook installer snapshots and operation data', () => {
    expect(isAgentHookInstallerSnapshot(hookSnapshot)).toBe(true)
    expect(isAgentHookInstallerSnapshot({ installers: [{ ...hookSnapshot.installers[0], source: 'antigravity' }] })).toBe(true)
    expect(isAgentHookInstallerSnapshot({ installers: [{ ...hookSnapshot.installers[0], source: 'unknown-agent' }] })).toBe(false)
    expect(isAgentHookInstallOperationData({ operation: 'install', source: 'codex', status: hookSnapshot.installers[0], snapshot: hookSnapshot })).toBe(true)
    expect(isAgentHookInstallOperationData({ operation: 'refresh', source: 'codex', status: hookSnapshot.installers[0], snapshot: hookSnapshot })).toBe(false)
  })

  it('validates Export MCP installer snapshots and operation data', () => {
    expect(isExportMcpInstallerSnapshot(exportMcpSnapshot)).toBe(true)
    expect(isExportMcpInstallerSnapshot({ ...exportMcpSnapshot, clients: [{ ...exportMcpSnapshot.clients[0], source: 'cursor' }] })).toBe(false)
    expect(
      isExportMcpInstallOperationData({
        operation: 'install',
        source: 'codex',
        status: exportMcpSnapshot.clients[0],
        snapshot: exportMcpSnapshot
      })
    ).toBe(true)
    expect(
      isExportMcpInstallOperationData({
        operation: 'refresh',
        source: 'codex',
        status: exportMcpSnapshot.clients[0],
        snapshot: exportMcpSnapshot
      })
    ).toBe(false)
  })
})

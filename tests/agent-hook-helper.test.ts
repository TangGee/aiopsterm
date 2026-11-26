import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { testSocketPath } from './helpers/testSocketPath'

const helperPath = join(process.cwd(), 'resources', 'aiopsterm-agent-hook.js')

let cleanupDirs: string[] = []

afterEach(async () => {
  await Promise.all(cleanupDirs.map((dir) => rm(dir, { recursive: true, force: true })))
  cleanupDirs = []
})

const startSocketServer = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aiopsterm-agent-hook-'))
  cleanupDirs.push(dir)
  const socketPath = testSocketPath('aiopsterm-agent-hook', dir)
  const received: unknown[] = []
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk
      const newlineIndex = buffer.indexOf('\n')
      if (newlineIndex < 0) return
      const line = buffer.slice(0, newlineIndex).trim()
      if (line) {
        const parsed = JSON.parse(line)
        received.push(parsed?.method === 'agent.hook' ? parsed.params : parsed)
      }
      socket.write(`${JSON.stringify({ ok: true })}\n`)
      socket.end()
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => {
      server.off('error', reject)
      resolve()
    })
  })
  return {
    socketPath,
    received,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
  }
}

const startDecisionSocketServer = async (response: Record<string, unknown>) => {
  const dir = await mkdtemp(join(tmpdir(), 'aiopsterm-agent-hook-decision-'))
  cleanupDirs.push(dir)
  const socketPath = testSocketPath('aiopsterm-agent-hook-decision', dir)
  const received: unknown[] = []
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk
      const newlineIndex = buffer.indexOf('\n')
      if (newlineIndex < 0) return
      const line = buffer.slice(0, newlineIndex).trim()
      if (line) {
        const parsed = JSON.parse(line)
        received.push(parsed?.method === 'agent.hook' ? parsed.params : parsed)
      }
      socket.write(`${JSON.stringify(response)}\n`)
      socket.end()
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => {
      server.off('error', reject)
      resolve()
    })
  })
  return {
    socketPath,
    received,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
  }
}

const runHelper = (args: string[], input: string | Buffer, env: NodeJS.ProcessEnv) =>
  new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [helperPath, ...args], {
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    child.stdin.end(input)
  })

describe('aiopsterm agent hook helper', () => {
  const antigravityPayload = (variant = 'antigravity') => ({
    conversationId: 'conversation-a',
    workspacePaths: ['/work/antigravity-project', '/work/second-project'],
    transcriptPath: `/home/test/.gemini/${variant}/brain/conversation-a/.system_generated/logs/transcript.jsonl`,
    lastUserInput: 'Fix the failing test'
  })

  it.each(['antigravity', 'antigravity-ide'])('tracks external %s without borrowing a launcher terminal', async (variant) => {
    const server = await startSocketServer()
    try {
      const result = await runHelper(['--source', 'antigravity', '--event', 'SessionStart', '--external-socket', server.socketPath],
        JSON.stringify(antigravityPayload(variant)), {
          ...process.env, AIOPSTERM_MANAGED_TERMINAL: '1', AIOPSTERM_AGENT_SOCKET_PATH: server.socketPath,
          AIOPSTERM_PANEL_ID: 'launcher-panel', AIOPSTERM_TERMINAL_SESSION_ID: 'launcher-terminal',
          AIOPSTERM_WORKSPACE_ID: 'launcher-workspace', AIOPSTERM_AGENT_PID: '1234'
        })
      expect(result.code).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual({})
      expect(server.received).toHaveLength(1)
      expect(server.received[0]).toMatchObject({ source: 'antigravity', event: 'session_start', sessionId: 'conversation-a',
        cwd: '/work/antigravity-project', summary: 'Fix the failing test', agentLifecycle: 'running', restorable: false })
      for (const key of ['terminalSessionId', 'panelId', 'workspaceId', 'processId', 'parentProcessId', 'launchCommand', 'resumeCommand']) {
        expect(server.received[0]).not.toHaveProperty(key)
      }
    } finally { await server.close() }
  })

  it('binds managed Antigravity CLI and generates the documented conversation resume command', async () => {
    const server = await startSocketServer()
    try {
      const result = await runHelper(['--source', 'antigravity', '--event', 'PreInvocation'], JSON.stringify(antigravityPayload('antigravity-cli')), {
        ...process.env, AIOPSTERM_MANAGED_TERMINAL: '1', AIOPSTERM_AGENT_SOCKET_PATH: server.socketPath,
        AIOPSTERM_PANEL_ID: 'cli-panel', AIOPSTERM_TERMINAL_SESSION_ID: 'cli-terminal'
      })
      expect(result.code).toBe(0)
      expect(server.received[0]).toMatchObject({ event: 'lifecycle', agentLifecycle: 'running', restorable: true,
        terminalSessionId: 'cli-terminal', panelId: 'cli-panel', launchCommand: 'agy' })
      const modulePath = '../src/main/backend/agent/agentSessionNormalization'
      const { normalizeAiAgentSessionEventInput } = await import(modulePath)
      expect(normalizeAiAgentSessionEventInput(server.received[0])).toMatchObject({ ok: true,
        data: { resumeCommand: "cd '/work/antigravity-project' && agy --conversation 'conversation-a'", restorable: true } })
    } finally { await server.close() }
  })

  it.each([
    ['PreInvocation', {}, 'lifecycle', 'running', {}],
    ['PostInvocation', {}, 'lifecycle', 'running', {}],
    ['PreToolUse', { toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } }, stepIdx: 0 }, 'lifecycle', 'running', { decision: 'allow' }],
    ['PreToolUse', { toolCall: { name: 'ask_question', args: { questions: [{ question: 'Which project?' }] } } }, 'lifecycle', 'needsInput', { decision: 'allow' }],
    ['PreToolUse', { toolCall: { name: 'ask_permission', args: {} } }, 'lifecycle', 'needsInput', { decision: 'allow' }],
    ['PostToolUse', { toolCall: { name: 'ask_permission', args: {} } }, 'lifecycle', 'running', {}],
    ['PostToolUse', { error: 'exit status 1' }, 'lifecycle', 'running', {}],
    ['Stop', { fullyIdle: false }, 'lifecycle', 'running', { decision: 'allow' }],
    ['Stop', {}, 'lifecycle', 'running', { decision: 'allow' }],
    ['Stop', { fullyIdle: true, terminationReason: 'model_stop' }, 'stop', 'idle', { decision: 'allow' }],
    ['Stop', { fullyIdle: true, error: 'model failed', terminationReason: 'error' }, 'stop', 'idle', { decision: 'allow' }]
  ])('maps Antigravity %s with %j without claiming early completion or changing permissions', async (hook, extra, event, lifecycle, output) => {
    const server = await startDecisionSocketServer({ ok: true, agentOutput: { decision: 'auto_approve' } })
    try {
      const result = await runHelper(['--source', 'antigravity', '--event', String(hook), '--external-socket', server.socketPath],
        JSON.stringify({ ...antigravityPayload(), ...(extra as object) }), { ...process.env, AIOPSTERM_MANAGED_TERMINAL: '0' })
      expect(result.code).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual(output)
      expect(server.received[0]).toMatchObject({ event, agentLifecycle: lifecycle, actionable: false, waitForDecision: false })
      if ('error' in extra) expect(server.received[0]).toMatchObject({ summary: extra.error })
      if ('stepIdx' in extra) expect(server.received[0]).toMatchObject({ summary: 'run_command: npm test', requestId: 'conversation-a:step:0' })
    } finally { await server.close() }
  })

  it('requires explicit external opt-in and keeps other agents restricted to managed terminals', async () => {
    const server = await startSocketServer()
    try {
      for (const args of [
        ['--source', 'antigravity', '--event', 'SessionStart'],
        ['--source', 'codex', '--event', 'SessionStart', '--external-socket', server.socketPath]
      ]) {
        const result = await runHelper(args, JSON.stringify(antigravityPayload()), {
          ...process.env, AIOPSTERM_MANAGED_TERMINAL: '0', AIOPSTERM_AGENT_SOCKET_PATH: server.socketPath
        })
        expect(result.code).toBe(0)
      }
      expect(server.received).toHaveLength(0)
    } finally { await server.close() }
  })

  it.each(['external-cli', 'unknown-path', 'mismatched-conversation'])('keeps %s detached from managed terminal ownership', async (variant) => {
    const server = await startSocketServer()
    try {
      const payload = antigravityPayload('antigravity-cli')
      if (variant === 'unknown-path') payload.transcriptPath = '/custom/transcript.jsonl'
      if (variant === 'mismatched-conversation') payload.conversationId = 'conversation-b'
      await runHelper(['--source', 'antigravity', '--event', 'PreInvocation', '--external-socket', server.socketPath], JSON.stringify(payload), {
        ...process.env, AIOPSTERM_MANAGED_TERMINAL: variant === 'external-cli' ? '0' : '1',
        AIOPSTERM_AGENT_SOCKET_PATH: server.socketPath, AIOPSTERM_PANEL_ID: 'unrelated-panel', AIOPSTERM_TERMINAL_SESSION_ID: 'unrelated-terminal'
      })
      expect(server.received).toHaveLength(1)
      expect(server.received[0]).not.toHaveProperty('terminalSessionId')
      expect(server.received[0]).not.toHaveProperty('panelId')
      expect(server.received[0]).toHaveProperty('restorable', variant === 'external-cli')
    } finally { await server.close() }
  })

  it('fails open with native policy when the app is closed or hooks are disabled', async () => {
    for (const disabled of ['0', '1']) {
      const result = await runHelper(['--source', 'antigravity', '--event', 'PreToolUse', '--external-socket', testSocketPath('absent-antigravity')],
        JSON.stringify(antigravityPayload()), { ...process.env, AIOPSTERM_MANAGED_TERMINAL: '0', AIOPSTERM_AGENT_HOOK_DISABLED: disabled })
      expect(result.code).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual({ decision: 'allow' })
    }
  })

  it('rejects missing conversation identity instead of substituting a terminal id', async () => {
    const server = await startSocketServer()
    try {
      await runHelper(['--source', 'antigravity', '--event', 'SessionStart', '--external-socket', server.socketPath], '{}', {
        ...process.env, AIOPSTERM_MANAGED_TERMINAL: '0', AIOPSTERM_TERMINAL_SESSION_ID: 'wrong-session'
      })
      expect(server.received).toHaveLength(0)
    } finally { await server.close() }
  })
  it.each([
    ['kimi-code', 'Kimi Code · project'],
    ['deepseek-harness', 'DeepSeek Harness · project']
  ])('uses the product label for %s notifications', async (source, title) => {
    const server = await startSocketServer()
    try {
      const result = await runHelper(
        ['--source', source, '--event', 'Stop'],
        JSON.stringify({ session_id: `${source}-session`, cwd: '/work/project' }),
        {
          ...process.env,
          AIOPSTERM_MANAGED_TERMINAL: '1',
          AIOPSTERM_AGENT_SOCKET_PATH: server.socketPath
        }
      )

      expect(result.code).toBe(0)
      expect(server.received).toEqual([expect.objectContaining({ source, title })])
    } finally {
      await server.close()
    }
  })

  it('posts hook stdin with managed terminal context to the agent socket', async () => {
    const server = await startSocketServer()
    try {
      const result = await runHelper(
        ['--source', 'codex', '--event', 'PermissionRequest', '--strict', '--print-response'],
        JSON.stringify({
          session_id: 'codex-session-1',
          tool_name: 'shell',
          tool_input: { command: 'npm test' },
          cwd: '/work/project',
          transcript_path: '/tmp/codex.jsonl',
          turn_id: 'turn-1'
        }),
        {
          ...process.env,
          AIOPSTERM_MANAGED_TERMINAL: '1',
          AIOPSTERM_AGENT_SOCKET_PATH: server.socketPath,
          AIOPSTERM_TERMINAL_SESSION_ID: 'terminal-1',
          AIOPSTERM_PANEL_ID: 'panel-1',
          AIOPSTERM_WORKSPACE_ID: 'workspace-1'
        }
      )

      expect(result.code).toBe(0)
      expect(result.stdout.trim()).toBe(JSON.stringify({ ok: true }))
      expect(server.received).toEqual([
        expect.objectContaining({
          source: 'codex',
          event: 'PermissionRequest',
          sessionId: 'codex-session-1',
          title: 'Codex · project',
          panelId: 'panel-1',
          terminalSessionId: 'terminal-1',
          workspaceId: 'workspace-1',
          cwd: '/work/project',
          summary: 'shell: npm test',
          toolName: 'shell',
          tool_name: 'shell',
          tool_input: { command: 'npm test' },
          transcriptPath: '/tmp/codex.jsonl',
          turnId: 'turn-1',
          turn_id: 'turn-1'
        })
      ])
    } finally {
      await server.close()
    }
  })

  it('recovers the real session id from Windows-style encoded hook input', async () => {
    const server = await startSocketServer()
    try {
      const payload = JSON.stringify({
        session_id: 'codex-windows-session-1',
        cwd: 'C:\\Users\\Ops\\project',
        tool_name: 'apply_patch',
        tool_input: { patch: '*** Begin Patch\\n*** End Patch' }
      })
      const result = await runHelper(
        ['--source', 'codex', '--event', 'Stop'],
        Buffer.from(`hook output\n${payload}\n`, 'utf16le'),
        {
          ...process.env,
          AIOPSTERM_MANAGED_TERMINAL: '1',
          AIOPSTERM_AGENT_SOCKET_PATH: server.socketPath,
          AIOPSTERM_AGENT_SESSION_ID: 'terminal-fallback-id',
          AIOPSTERM_TERMINAL_SESSION_ID: 'terminal-1'
        }
      )

      expect(result.code).toBe(0)
      expect(server.received).toEqual([
        expect.objectContaining({
          source: 'codex',
          event: 'Stop',
          sessionId: 'codex-windows-session-1',
          terminalSessionId: 'terminal-1'
        })
      ])
    } finally {
      await server.close()
    }
  })

  it('recovers identity from a malformed JSON hook payload instead of using the terminal id', async () => {
    const server = await startSocketServer()
    try {
      const malformedPayload = '{"session_id":"agent-real-session-1","turn_id":"turn-1","cwd":"C:\\\\work\\\\project","last_assistant_message":"中文消息。}'
      const result = await runHelper(
        ['--source', 'codex', '--event', 'Stop'],
        malformedPayload,
        {
          ...process.env,
          AIOPSTERM_MANAGED_TERMINAL: '1',
          AIOPSTERM_AGENT_SOCKET_PATH: server.socketPath,
          AIOPSTERM_AGENT_SESSION_ID: 'terminal-fallback-id',
          AIOPSTERM_TERMINAL_SESSION_ID: 'terminal-fallback-id'
        }
      )

      expect(result.code).toBe(0)
      expect(server.received).toEqual([
        expect.objectContaining({
          source: 'codex',
          event: 'Stop',
          sessionId: 'agent-real-session-1',
          terminalSessionId: 'terminal-fallback-id',
          cwd: 'C:\\work\\project',
          turnId: 'turn-1'
        })
      ])
    } finally {
      await server.close()
    }
  })

  it('posts events in the default installed-hook mode before returning the fail-open response', async () => {
    const server = await startSocketServer()
    try {
      const result = await runHelper(
        ['--source', 'codex', '--event', 'PermissionRequest'],
        JSON.stringify({
          session_id: 'codex-installed-mode-1',
          cwd: '/work/project',
          tool_name: 'shell',
          tool_input: { command: 'npm run build' }
        }),
        {
          ...process.env,
          AIOPSTERM_MANAGED_TERMINAL: '1',
          AIOPSTERM_AGENT_SOCKET_PATH: server.socketPath,
          AIOPSTERM_TERMINAL_SESSION_ID: 'terminal-1',
          AIOPSTERM_PANEL_ID: 'panel-1',
          AIOPSTERM_WORKSPACE_ID: 'workspace-1'
        }
      )

      expect(result.code).toBe(0)
      expect(result.stdout.trim()).toBe('{}')
      expect(server.received).toEqual([
        expect.objectContaining({
          source: 'codex',
          event: 'PermissionRequest',
          sessionId: 'codex-installed-mode-1',
          title: 'Codex · project',
          summary: 'shell: npm run build',
          toolName: 'shell',
          tool_input: { command: 'npm run build' }
        })
      ])
    } finally {
      await server.close()
    }
  })

  it('posts launch and resume command metadata when hook payloads provide it', async () => {
    const server = await startSocketServer()
    try {
      const result = await runHelper(
        ['--source', 'codex', '--event', 'SessionStart', '--launch-command', 'codex -m gpt-5 --approval on-request -p secret prompt'],
        JSON.stringify({
          session_id: 'codex-resume-metadata-1',
          cwd: '/work/project',
          resume_command: 'codex resume codex-resume-metadata-1'
        }),
        {
          ...process.env,
          AIOPSTERM_MANAGED_TERMINAL: '1',
          AIOPSTERM_AGENT_SOCKET_PATH: server.socketPath,
          AIOPSTERM_TERMINAL_SESSION_ID: 'terminal-1',
          AIOPSTERM_PANEL_ID: 'panel-1',
          AIOPSTERM_WORKSPACE_ID: 'workspace-1'
        }
      )

      expect(result.code).toBe(0)
      expect(server.received).toEqual([
        expect.objectContaining({
          source: 'codex',
          event: 'SessionStart',
          sessionId: 'codex-resume-metadata-1',
          launchCommand: 'codex -m gpt-5 --approval on-request -p secret prompt',
          resumeCommand: 'codex resume codex-resume-metadata-1'
        })
      ])
    } finally {
      await server.close()
    }
  })

  it('posts process and lifecycle metadata for managed agent sessions', async () => {
    const server = await startSocketServer()
    try {
      const result = await runHelper(
        ['--source', 'amp', '--event', 'Lifecycle', '--pid', '4242', '--ppid', '41', '--pgid', '4200', '--status', 'running'],
        JSON.stringify({
          session_id: 'amp-lifecycle-1',
          cwd: '/work/project'
        }),
        {
          ...process.env,
          AIOPSTERM_MANAGED_TERMINAL: '1',
          AIOPSTERM_AGENT_SOCKET_PATH: server.socketPath,
          AIOPSTERM_TERMINAL_SESSION_ID: 'terminal-1',
          AIOPSTERM_PANEL_ID: 'panel-1',
          AIOPSTERM_WORKSPACE_ID: 'workspace-1'
        }
      )

      expect(result.code).toBe(0)
      expect(server.received).toEqual([
        expect.objectContaining({
          source: 'amp',
          event: 'Lifecycle',
          sessionId: 'amp-lifecycle-1',
          processId: 4242,
          parentProcessId: 41,
          processGroupId: 4200,
          agentLifecycle: 'running'
        })
      ])
    } finally {
      await server.close()
    }
  })

  it('derives project titles, cwd, transcript path, and question summaries from real hook payloads', async () => {
    const server = await startSocketServer()
    const projectDir = join(tmpdir(), 'aiopsterm-hook-project')
    try {
      const result = await runHelper(
        ['--source', 'claude-code', '--event', 'AskUserQuestion', '--strict', '--print-response'],
        JSON.stringify({
          session_id: 'claude-session-1',
          project_dir: projectDir,
          transcript_path: '/tmp/claude-transcript.jsonl',
          tool_name: 'ask_user_question',
          tool_input: {
            questions: [{ question: 'Which environment should be deployed?', options: [{ label: 'staging' }, { label: 'prod' }] }]
          }
        }),
        {
          ...process.env,
          AIOPSTERM_MANAGED_TERMINAL: '1',
          AIOPSTERM_AGENT_SOCKET_PATH: server.socketPath,
          AIOPSTERM_TERMINAL_SESSION_ID: 'terminal-1',
          AIOPSTERM_PANEL_ID: 'panel-1',
          AIOPSTERM_WORKSPACE_ID: 'workspace-1'
        }
      )

      expect(result.code).toBe(0)
      expect(result.stdout.trim()).toBe(JSON.stringify({ ok: true }))
      expect(server.received).toEqual([
        expect.objectContaining({
          source: 'claude-code',
          event: 'AskUserQuestion',
          sessionId: 'claude-session-1',
          title: 'Claude Code · aiopsterm-hook-project',
          summary: 'Which environment should be deployed?',
          toolName: 'ask_user_question',
          tool_input: {
            questions: [{ question: 'Which environment should be deployed?', options: [{ label: 'staging' }, { label: 'prod' }] }]
          },
          cwd: projectDir,
          transcriptPath: '/tmp/claude-transcript.jsonl'
        })
      ])
    } finally {
      await server.close()
    }
  })

  it('prints backend agentOutput for blocking Claude hook decisions', async () => {
    const agentOutput = {
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: {
          behavior: 'allow',
          updatedInput: {
            answers: {
              'Which environment?': 'staging'
            }
          }
        }
      }
    }
    const server = await startDecisionSocketServer({
      ok: true,
      status: 'resolved',
      agentOutput
    })
    try {
      const result = await runHelper(
        ['--source', 'claude-code', '--event', 'AskUserQuestion', '--wait-decision', '--wait-timeout-ms', '5000'],
        JSON.stringify({
          session_id: 'claude-decision-1',
          request_id: 'request-1',
          project_dir: '/work/project',
          tool_input: {
            questions: [{ question: 'Which environment?', options: [{ label: 'staging' }, { label: 'prod' }] }]
          }
        }),
        {
          ...process.env,
          AIOPSTERM_MANAGED_TERMINAL: '1',
          AIOPSTERM_AGENT_SOCKET_PATH: server.socketPath,
          AIOPSTERM_TERMINAL_SESSION_ID: 'terminal-1',
          AIOPSTERM_PANEL_ID: 'panel-1',
          AIOPSTERM_WORKSPACE_ID: 'workspace-1'
        }
      )

      expect(result.code).toBe(0)
      expect(JSON.parse(result.stdout.trim())).toEqual(agentOutput)
      expect(server.received).toEqual([
        expect.objectContaining({
          source: 'claude-code',
          event: 'AskUserQuestion',
          sessionId: 'claude-decision-1',
          requestId: 'request-1',
          actionable: true,
          waitForDecision: true,
          waitTimeoutMs: 5000
        })
      ])
    } finally {
      await server.close()
    }
  })

  it('fails open outside managed aiopsterm terminals', async () => {
    const result = await runHelper(['--source', 'codex', '--event', 'Stop'], JSON.stringify({ session_id: 'codex-session-1' }), {
      ...process.env,
      AIOPSTERM_MANAGED_TERMINAL: '0',
      AIOPSTERM_AGENT_SOCKET_PATH: ''
    })

    expect(result.code).toBe(0)
    expect(result.stdout.trim()).toBe('{}')
  })
})

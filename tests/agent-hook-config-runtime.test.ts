import { spawnSync } from 'node:child_process'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentHookInstallerSource } from '../src/shared/contracts/agentHooks'

type AgentHookDefinition = {
  source: AgentHookInstallerSource
  events: Array<{ agentEvent: string; hookEvent: string; timeout: number }>
}

type AgentHookConfigRuntimeModule = {
  agentHookCommandFor(source: AgentHookInstallerSource, hookEvent: string, scriptPath: string, platform?: NodeJS.Platform, jsRuntimeExecutable?: string): string
  codexHookHash(eventName: string, command: string, timeout: number, matcher?: string): string
  fileHookMarker: string
  hookDefinitions: AgentHookDefinition[]
  installCodexHookTrust(content: string, configPath: string, hooks: Record<string, unknown>): string
  installCodexHooksFeature(content: string): string
  isOwnedHookCommand(command: unknown): boolean
  mergeAgentHookJson(
    existing: Record<string, unknown>,
    definition: AgentHookDefinition,
    scriptPath: string,
    install: boolean
  ): { config: Record<string, unknown>; removed: number }
  mergeOpenCodePluginRegistration(existing: Record<string, unknown>, install: boolean): Record<string, unknown>
  normalizeSource(value: unknown): AgentHookInstallerSource | null
  pluginFileContentFor(definition: AgentHookDefinition): string
  removeOwnedHooksFromGroups(value: unknown): { value: unknown; removed: number }
  rovoDevYamlHooksBlock(definition: AgentHookDefinition, scriptPath: string): string
  uninstallCodexHooksFeature(content: string): string
}

const loadRuntime = async () => {
  const modulePath = '../src/main/backend/agent/agentHookConfigRuntime'
  return import(modulePath) as Promise<AgentHookConfigRuntimeModule>
}

const definition = async (source: AgentHookInstallerSource) => {
  const runtime = await loadRuntime()
  return runtime.hookDefinitions.find((item) => item.source === source)!
}

const windowsIt = process.platform === 'win32' ? it : it.skip

describe('agentHookConfigRuntime', () => {
  it('merges the named Antigravity hook schema idempotently and preserves user hooks on uninstall', async () => {
    const runtime = await loadRuntime()
    const agent = await definition('antigravity')
    const userHooks = { 'user-linter': { PostToolUse: [{ matcher: 'run_command', hooks: [{ command: 'my-linter' }] }] } }
    const installed = runtime.mergeAgentHookJson(userHooks, agent, '/opt/hooks/aiopsterm-agent-hook.js', true).config
    const block = installed['aiopsterm-session'] as Record<string, Array<Record<string, unknown>>>
    expect(installed.hooks).toBeUndefined()
    expect(installed['user-linter']).toEqual(userHooks['user-linter'])
    expect(Object.keys(block).sort()).toEqual(['PostInvocation', 'PostToolUse', 'PreInvocation', 'PreToolUse', 'SessionStart', 'Stop'])
    const expectEventCommand = (command: unknown, event: string) => {
      expect(typeof command).toBe('string')
      if (process.platform === 'win32') {
        expect(command).toMatch(/^powershell\.exe .* -EncodedCommand [A-Za-z0-9+/=]+$/)
        const script = Buffer.from((command as string).split(' -EncodedCommand ')[1], 'base64').toString('utf16le')
        expect(script).toContain("-Source 'antigravity'")
        expect(script).toContain(`-Event '${event}'`)
      } else {
        expect(command).toContain("--source 'antigravity'")
        expect(command).toContain(`--event '${event}'`)
      }
    }
    for (const event of ['SessionStart', 'PreInvocation', 'PostInvocation', 'Stop']) {
      expect(block[event]).toEqual([{ type: 'command', timeout: 5, command: expect.any(String) }])
      expectEventCommand(block[event][0].command, event)
    }
    for (const event of ['PreToolUse', 'PostToolUse']) {
      expect(block[event]).toEqual([{ matcher: '*', hooks: [{ type: 'command', timeout: 5, command: expect.any(String) }] }])
      expectEventCommand((block[event][0].hooks as Array<Record<string, unknown>>)[0].command, event)
    }
    expect(runtime.mergeAgentHookJson(installed, agent, '/opt/hooks/aiopsterm-agent-hook.js', true).config).toEqual(installed)
    block.Stop.push({ type: 'command', command: 'user-stop' })
    const removed = runtime.mergeAgentHookJson(installed, agent, '/opt/hooks/aiopsterm-agent-hook.js', false)
    expect(removed.removed).toBe(6)
    expect(removed.config).toEqual({ ...userHooks, 'aiopsterm-session': { Stop: [{ type: 'command', command: 'user-stop' }] } })
  })

  it('does not overwrite a conflicting Antigravity named hook', async () => {
    const runtime = await loadRuntime()
    const agent = await definition('antigravity')
    const existing = { 'aiopsterm-session': { Stop: [{ command: 'user-owned' }] } }
    expect(() => runtime.mergeAgentHookJson(existing, agent, '/opt/hook.js', true)).toThrow('already belongs')
    expect(runtime.mergeAgentHookJson(existing, agent, '/opt/hook.js', false).config).toEqual(existing)
  })

  it('does not advertise disabled or incomplete Antigravity definitions as installed', async () => {
    const modulePath = '../src/main/backend/agent/agentHookConfigRuntime'
    const { hookDefinitions, mergeAgentHookJson, configHasOwnedHooks } = await import(modulePath)
    const agent = hookDefinitions.find((item: { source: string }) => item.source === 'antigravity')!
    const installed = mergeAgentHookJson({}, agent, '/opt/hook.js', true).config
    expect(configHasOwnedHooks(installed, agent)).toBe(true)
    const block = installed['aiopsterm-session'] as Record<string, unknown>
    block.enabled = false
    const reinstalled = mergeAgentHookJson(installed, agent, '/opt/hook.js', true).config
    expect(reinstalled['aiopsterm-session']).toHaveProperty('enabled', false)
    expect(configHasOwnedHooks(reinstalled, agent)).toBe(false)
    block.enabled = true
    delete block.Stop
    expect(configHasOwnedHooks(installed, agent)).toBe(false)
  })

  it('quotes the Antigravity external socket and preserves default policy on launcher failure', async () => {
    const modulePath = '../src/main/backend/agent/agentHookConfigRuntime'
    const { agentHookCommandFor } = await import(modulePath)
    const socket = "/tmp/socket ' with spaces"
    const command = agentHookCommandFor('antigravity', 'PreToolUse', '/missing/helper.js', 'linux', '/missing/runtime', socket)
    expect(command).toContain("--external-socket '/tmp/socket '\\'' with spaces'")
    if (process.platform !== 'win32') {
      const result = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' })
      expect(result.status).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual({ decision: 'allow' })
    }
    const win = agentHookCommandFor('antigravity', 'Stop', 'C:\\hooks\\helper.js', 'win32', 'C:\\app.exe', "\\\\.\\pipe\\agent ' one")
    const decoded = Buffer.from(win.split(' ').at(-1)!, 'base64').toString('utf16le')
    expect(decoded).toContain("-ExternalSocket '\\\\.\\pipe\\agent '' one'")
    expect(decoded).toContain('Write-Output \'{"decision":"allow"}\'')
    expect(agentHookCommandFor('codex', 'Stop', '/opt/helper.js', 'linux', '/opt/app', socket)).not.toContain('--external-socket')
  })
  it('normalizes source aliases and renders fail-open hook commands', async () => {
    const runtime = await loadRuntime()
    const jsRuntime = '/opt/aiopsterm/aiopsterm'

    expect(runtime.normalizeSource('claude_code')).toBe('claude-code')
    expect(runtime.normalizeSource('open-code')).toBe('opencode')
    expect(runtime.normalizeSource('unknown-agent')).toBeNull()
    expect(runtime.agentHookCommandFor('claude-code', 'PermissionRequest', '/opt/aiopsterm/agent hook.js', 'linux', jsRuntime)).toBe(
      "ELECTRON_RUN_AS_NODE=1 AIOPSTERM_AGENT_HOOK_MARKER=aiopsterm-agent-hook-v1 '/opt/aiopsterm/aiopsterm' '/opt/aiopsterm/agent hook.js' --source 'claude-code' --event 'PermissionRequest' --wait-decision --wait-timeout-ms 120000 || echo '{}'"
    )
  })

  it('renders Windows fail-open hook commands without requiring POSIX shell builtins', async () => {
    const runtime = await loadRuntime()
    const jsRuntime = 'C:\\Program Files\\aiopsterm\\aiopsterm.exe'

    const command = runtime.agentHookCommandFor('claude-code', 'AskUserQuestion', 'C:\\Program Files\\aiopsterm\\aiopsterm-agent-hook.js', 'win32', jsRuntime)
    expect(command).toMatch(/^powershell\.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand [A-Za-z0-9+/=]+$/)
    const decoded = Buffer.from(command.split(' ').at(-1)!, 'base64').toString('utf16le')
    expect(decoded).toContain("& 'C:\\Program Files\\aiopsterm\\aiopsterm-agent-hook-v1.ps1'")
    expect(decoded).toContain("-Runtime 'C:\\Program Files\\aiopsterm\\aiopsterm.exe'")
    expect(decoded).toContain("-Source 'claude-code' -Event 'AskUserQuestion' -WaitDecision")
  })

  it('uses the shell-neutral Windows launcher for every command-based agent', async () => {
    const runtime = await loadRuntime()
    for (const agent of runtime.hookDefinitions.filter((item) => item.events.length)) {
      for (const event of agent.events) {
        const command = runtime.agentHookCommandFor(agent.source, event.hookEvent, 'C:\\Users\\Ops User\\agent-hooks\\aiopsterm-agent-hook.js', 'win32', 'C:\\Program Files\\aiopsterm\\aiopsterm.exe')
        expect(command).toMatch(/^powershell\.exe .* -EncodedCommand [A-Za-z0-9+/=]+$/)
        expect(runtime.isOwnedHookCommand(command)).toBe(true)
        const decoded = Buffer.from(command.split(' ').at(-1)!, 'base64').toString('utf16le')
        expect(decoded).toContain(`-Source '${agent.source}' -Event '${event.hookEvent}'`)
      }
    }
  })

  windowsIt('runs the same Windows hook command through CMD and PowerShell', async () => {
    const runtime = await loadRuntime()
    const root = await mkdtemp(join(tmpdir(), 'aiopsterm-hook-shells-'))
    try {
      const scriptPath = join(root, 'aiopsterm-agent-hook.js')
      const launcherPath = join(root, 'aiopsterm-agent-hook-v1.ps1')
      await copyFile(join(process.cwd(), 'resources', 'aiopsterm-agent-hook-v1.ps1'), launcherPath)
      await writeFile(
        scriptPath,
        `const chunks = []
process.stdin.on('data', (chunk) => chunks.push(chunk))
process.stdin.on('end', () => {
  const payload = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, ''))
  const valid = process.env.ELECTRON_RUN_AS_NODE === '1' &&
    process.env.AIOPSTERM_AGENT_HOOK_MARKER === 'aiopsterm-agent-hook-v1' &&
    process.argv.includes('codex') && process.argv.includes('SessionStart') &&
    payload.session_id === 'shell-smoke' &&
    payload.last_assistant_message === 'Windows 中文消息以中文句号结束。'
  process.stdout.write(JSON.stringify({ received: valid }))
  process.exitCode = valid ? 0 : 7
})
`,
        'utf-8'
      )
      const command = runtime.agentHookCommandFor('codex', 'SessionStart', scriptPath, 'win32', process.execPath)
      const input = JSON.stringify({ session_id: 'shell-smoke', last_assistant_message: 'Windows 中文消息以中文句号结束。' })
      const invocations = [
        { shell: process.env.COMSPEC || 'cmd.exe', args: ['/D', '/S', '/C', command] },
        { shell: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command] }
      ]

      for (const invocation of invocations) {
        const result = spawnSync(invocation.shell, invocation.args, {
          input,
          encoding: 'utf-8',
          env: { ...process.env, AIOPSTERM_AGENT_HOOK_DEBUG: '1' }
        })
        expect(result.status, result.stderr).toBe(0)
        expect(result.stdout, `${invocation.shell}: ${result.stderr}`).toContain('{"received":true}')
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('merges grouped, flat, and Kiro JSON hooks while preserving user entries', async () => {
    const runtime = await loadRuntime()
    const codex = await definition('codex')
    const cursor = await definition('cursor')
    const kiro = await definition('kiro')

    const grouped = runtime.mergeAgentHookJson(
      { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'python3 user-stop.py', timeout: 20 }] }] } },
      codex,
      '/opt/aiopsterm/hook.js',
      true
    )
    expect((grouped.config.hooks as any).Stop).toHaveLength(2)
    expect((grouped.config.hooks as any).AskUserQuestion[0].hooks[0]).toEqual({
      type: 'command',
      command: runtime.agentHookCommandFor('codex', 'AskUserQuestion', '/opt/aiopsterm/hook.js'),
      timeout: 5
    })
    expect(runtime.isOwnedHookCommand((grouped.config.hooks as any).Stop[1].hooks[0].command)).toBe(true)

    const flat = runtime.mergeAgentHookJson({ version: 1 }, cursor, '/opt/aiopsterm/hook.js', true)
    expect((flat.config.hooks as any).beforeSubmitPrompt[0]).toEqual({
      command: runtime.agentHookCommandFor('cursor', 'prompt_submit', '/opt/aiopsterm/hook.js'),
      timeout: 5
    })

    const kiroResult = runtime.mergeAgentHookJson({}, kiro, '/opt/aiopsterm/hook.js', true)
    expect(kiroResult.config).toEqual(expect.objectContaining({ name: 'aiopsterm', tools: ['*'] }))
    expect((kiroResult.config.hooks as any).agentSpawn[0]).toEqual({
      command: runtime.agentHookCommandFor('kiro', 'SessionStart', '/opt/aiopsterm/hook.js'),
      timeout_ms: 5000
    })
  })

  it('removes only aiopsterm-owned grouped hooks', async () => {
    const runtime = await loadRuntime()
    const owned = runtime.agentHookCommandFor('codex', 'Stop', '/opt/aiopsterm/hook.js')

    expect(
      runtime.removeOwnedHooksFromGroups([
        { matcher: '', hooks: [{ command: 'python3 user.py' }, { command: owned }] },
        { command: owned }
      ])
    ).toEqual({
      removed: 2,
      value: [{ matcher: '', hooks: [{ command: 'python3 user.py' }] }]
    })
  })

  it('updates Codex feature and trust TOML blocks idempotently', async () => {
    const runtime = await loadRuntime()
    const codex = await definition('codex')
    const command = runtime.agentHookCommandFor('codex', 'Stop', '/opt/aiopsterm/hook.js')
    const installed = runtime.installCodexHooksFeature('[features]\nhooks = false\n')
    const hooks = runtime.mergeAgentHookJson({}, codex, '/opt/aiopsterm/hook.js', true).config.hooks as Record<string, unknown>
    const trusted = runtime.installCodexHookTrust(installed, '/home/ops/.codex/hooks.json', hooks)

    expect(installed).toContain('hooks = true')
    expect(runtime.uninstallCodexHooksFeature(trusted)).toBe('[features]\nhooks = false\n')
    expect(trusted).toContain('[hooks.state."/home/ops/.codex/hooks.json:stop:0:0"]')
    expect(trusted).toContain(`trusted_hash = "${runtime.codexHookHash('Stop', command, 5)}"`)
    expect(trusted).toContain('[hooks.state."/home/ops/.codex/hooks.json:ask_user_question:0:0"]')
  })

  it('renders plugin file templates, YAML hooks, and OpenCode registration without user plugin loss', async () => {
    const runtime = await loadRuntime()
    const opencode = await definition('opencode')
    const amp = await definition('amp')
    const rovodev = await definition('rovodev')

    expect(runtime.pluginFileContentFor(opencode)).toContain(runtime.fileHookMarker)
    expect(runtime.pluginFileContentFor(opencode)).toContain('source = "opencode"')
    expect(runtime.pluginFileContentFor(amp)).toContain('source = "amp"')

    const yaml = runtime.rovoDevYamlHooksBlock(rovodev, '/opt/aiopsterm/hook.js')
    expect(yaml).toContain('aiopsterm-rovodev-hooks begin')
    expect(yaml).toContain('SessionStart')
    expect(yaml).toContain(process.platform === 'win32' ? '-EncodedCommand' : 'AIOPSTERM_AGENT_HOOK_MARKER=aiopsterm-agent-hook-v1')

    expect(runtime.mergeOpenCodePluginRegistration({ plugin: ['user-plugin'] }, true).plugin).toEqual(['user-plugin', './plugins/aiopsterm-session.js'])
    expect(runtime.mergeOpenCodePluginRegistration({ plugin: ['user-plugin', './plugins/aiopsterm-session.js'] }, false).plugin).toEqual(['user-plugin'])
  })
})

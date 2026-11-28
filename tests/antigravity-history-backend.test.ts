import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAgentSessionImportRuntime } from '../src/main/backend/agent/agentSessionImportRuntime'
import { createAgentSessionContentRuntime } from '../src/main/backend/agent/agentSessionContentRuntime'
import type { ManagedAiSessionRecord } from '../src/shared/contracts/managedAiSessions'

const roots: string[] = []
const newHome = async () => {
  const root = await mkdtemp(join(tmpdir(), 'aiopsterm-antigravity-history-'))
  roots.push(root)
  return root
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

// Field names follow the vendor's transcript export, not aiopsterm hook payloads.
const step = (step_index: number, source: string, type: string, content: string) => ({
  step_index, source, type, status: 'DONE', created_at: '2026-11-28T00:00:00Z', content
})
const user = step(0, 'USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>Find the failed deployment</USER_REQUEST>')
const reply = step(1, 'MODEL', 'PLANNER_RESPONSE', 'The service is healthy now.')
const save = async (path: string, records: unknown[], tail = '') => {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, records.map((record) => JSON.stringify(record)).join('\n') + '\n' + tail)
}
const transcript = (home: string, variant = 'antigravity', id = 'session-1', full = false) =>
  join(home, '.gemini', variant, 'brain', id, '.system_generated', 'logs', full ? 'transcript_full.jsonl' : 'transcript.jsonl')
const importer = (home: string) => createAgentSessionImportRuntime({
  getHomeDir: () => home, getEnv: () => ({}), cacheTtlMs: 0
})
const contents = (home: string, session: ManagedAiSessionRecord) => createAgentSessionContentRuntime({
  loadStoreIfNeeded: async () => undefined, getSession: () => session,
  getHomeDir: () => home, getUserDataPath: () => home, getEnv: () => ({}), now: () => 100
})
const importedSession = async (home: string) => {
  const sessions = await importer(home).importSessions()
  expect(sessions).toHaveLength(1)
  return { ...sessions[0], decisions: [] } as ManagedAiSessionRecord
}
const inputFor = (session: ManagedAiSessionRecord) => ({ source: session.source, sessionId: session.id })

describe('Antigravity native history', () => {
  it.each(['antigravity', 'antigravity-ide', 'antigravity-cli'])('discovers pre-hook %s history with its original identity and content', async (variant) => {
    const home = await newHome()
    await save(transcript(home, variant), [user, reply])
    const session = await importedSession(home)
    expect(session).toMatchObject({
      id: 'session-1', source: 'antigravity', title: 'Find the failed deployment',
      restorable: variant === 'antigravity-cli', state: 'idle', requestKind: 'telemetry'
    })
    expect(session.terminalSessionId).toBeUndefined()
    if (variant === 'antigravity-cli') expect(session.resumeCommand).toBe("agy --conversation 'session-1'")
    else expect(session.resumeCommand).toBeUndefined()
    const result = await contents(home, session).list(inputFor(session))
    expect(result.ok).toBe(true)
    expect(result.data).toMatchObject({ format: 'jsonl', editable: false, total: 2 })
    expect(result.data?.records).toEqual([
      expect.objectContaining({ role: 'user', content: user.content }),
      expect.objectContaining({ role: 'assistant', content: reply.content })
    ])
  })

  it('merges compact/full files into one session, expands truncated steps and searches full text', async () => {
    const home = await newHome()
    const fullText = 'x'.repeat(20_000) + ' deployment root cause'
    await save(transcript(home), [user, { ...reply, content: 'x...', truncated_fields: ['content'] }])
    await save(transcript(home, 'antigravity', 'session-1', true), [user, { ...reply, content: fullText }])
    const session = await importedSession(home)
    const runtime = contents(home, session)
    const result = await runtime.list({ ...inputFor(session), query: 'root cause', limit: 1, maxContentChars: 300 })
    expect(result.data).toMatchObject({ total: 2, matchTotal: 1 })
    const record = result.data!.records[0]
    expect(record).toMatchObject({ contentTruncated: true, fullLength: fullText.length, editable: false })
    const complete = await runtime.getRecord({ ...inputFor(session), recordId: record.recordId, maxContentChars: 100_000 })
    expect(complete.data?.record).toMatchObject({ content: fullText, contentTruncated: false })
    expect(complete.data?.record.locationLabel).toContain('transcript_full.jsonl')
    const changed = fullText + ' confirmed'
    await save(transcript(home, 'antigravity', 'session-1', true), [user, { ...reply, content: changed }])
    const updated = await runtime.list({ ...inputFor(session), query: 'confirmed' })
    expect(updated.data?.matchTotal).toBe(1)
    expect(updated.data?.sourceRevision).not.toBe(result.data?.sourceRevision)
  })

  it('reads tools, thoughts, errors and unknown records without dropping history', async () => {
    const home = await newHome()
    const toolCall = { name: 'run_command', args: { CommandLine: 'uptime' } }
    await save(transcript(home), [
      user,
      { ...reply, thinking: 'Check service status', tool_calls: [toolCall], error: 'connection closed' },
      { step_index: 2, type: 'FUTURE_RECORD', opaque: { preserved: true } }
    ])
    const session = await importedSession(home)
    const runtime = contents(home, session)
    const result = await runtime.list(inputFor(session))
    expect(result.data?.records.map((record) => record.messageType)).toEqual([
      'message', 'message', 'reasoning', 'tool call', 'error', 'raw-json'
    ])
    expect(result.data?.records.find((record) => record.role === 'tool')?.content).toBe(JSON.stringify(toolCall, null, 2))
    const secondPage = await runtime.list({ ...inputFor(session), offset: 2, limit: 2 })
    expect(secondPage.data).toMatchObject({ total: 6, offset: 2 })
    expect(secondPage.data?.records).toEqual(result.data?.records.slice(2, 4))
  })

  it('retains the truncation marker when full data is missing, mismatched or stale', async () => {
    const home = await newHome()
    await save(transcript(home), [user, { ...reply, content: 'short', truncated_fields: ['content'] }])
    const session = await importedSession(home)
    const runtime = contents(home, session)
    for (const full of [null, { ...reply, step_index: 9 }, { ...reply, status: 'ACTIVE' }, { ...reply, created_at: '2020-01-01T00:00:00Z' }]) {
      if (full) await save(transcript(home, 'antigravity', 'session-1', true), [user, full])
      const result = await runtime.list(inputFor(session))
      expect(result.data?.total).toBe(3)
      expect(result.data?.records[1].content).toBe('short')
      expect(result.data?.records[2]).toMatchObject({ messageType: 'source truncated', content: '[\n  "content"\n]' })
    }
  })

  it('supports full-only exports and skips incomplete trailing lines', async () => {
    const home = await newHome()
    await save(transcript(home, 'antigravity', 'session-1', true), [user, reply], '{"step_index":2')
    const session = await importedSession(home)
    const result = await contents(home, session).list(inputFor(session))
    expect(result.data?.total).toBe(2)
  })

  it('reads history beyond the importer metadata window and handles absent zero step indexes', async () => {
    const home = await newHome()
    const { step_index: _index, ...zero } = user
    const records = [zero, ...Array.from({ length: 180 }, (_, index) => ({ ...reply, step_index: index + 1, content: 'x'.repeat(25_000) })),
      step(181, 'MODEL', 'PLANNER_RESPONSE', 'old history remains searchable')]
    await save(transcript(home), records)
    const session = await importedSession(home)
    const result = await contents(home, session).list({ ...inputFor(session), query: 'old history' })
    expect(result.data).toMatchObject({ total: 182, matchTotal: 1 })
    expect(result.data?.records[0]).toMatchObject({ ordinal: 181, content: 'old history remains searchable' })
  })

  it('falls back to a valid full export when the compact file is still being written', async () => {
    const home = await newHome()
    await save(transcript(home), [], '{"step_index":')
    await save(transcript(home, 'antigravity', 'session-1', true), [user, reply])
    const session = await importedSession(home)
    expect(session.transcriptPath).toMatch(/transcript_full\.jsonl$/)
    expect((await contents(home, session).list(inputFor(session))).data?.total).toBe(2)
  })

  it('matches full steps by identity and never resurrects removed steps from an older full export', async () => {
    const home = await newHome()
    await save(transcript(home), [user, { ...reply, content: 'short', truncated_fields: ['content'] }])
    await save(transcript(home, 'antigravity', 'session-1', true), [{ ...reply, truncated_fields: [] }, user, step(8, 'MODEL', 'PLANNER_RESPONSE', 'removed step')])
    const session = await importedSession(home)
    const result = await contents(home, session).list(inputFor(session))
    expect(result.data?.total).toBe(2)
    expect(result.data?.records[1].content).toBe(reply.content)
    expect(result.data?.records[1].locationLabel).toBe('transcript_full.jsonl line 1 /content')
  })

  it('rejects edits and deletion without touching the native export', async () => {
    const home = await newHome()
    const path = transcript(home)
    await save(path, [user, reply])
    const before = await readFile(path, 'utf-8')
    const session = await importedSession(home)
    const runtime = contents(home, session)
    const result = await runtime.list(inputFor(session))
    const record = result.data!.records[0]
    const target = { ...inputFor(session), recordId: record.recordId, sourceRevision: record.sourceRevision }
    expect(await runtime.updateRecord({ ...target, content: 'changed', force: true })).toMatchObject({ ok: false, errorCode: 'MANAGED_AI_CONTENT_READ_ONLY' })
    expect(await runtime.deleteRecord(target)).toMatchObject({ ok: false, errorCode: 'MANAGED_AI_CONTENT_READ_ONLY' })
    expect(await readFile(path, 'utf-8')).toBe(before)
  })

  it('discovers newly created histories on refresh and ignores empty or unrelated files', async () => {
    const home = await newHome()
    const runtime = importer(home)
    expect(await runtime.importSessions()).toEqual([])
    await save(transcript(home, 'antigravity', 'empty'), [])
    await save(transcript(home, 'antigravity', 'foreign'), [{ message: 'not an Antigravity step' }])
    await save(transcript(home), [user])
    expect((await runtime.importSessions()).map((session) => session.id)).toEqual(['session-1'])
    await save(transcript(home, 'antigravity', 'session-2'), [user, reply])
    expect((await runtime.importSessions()).map((session) => session.id).sort()).toEqual(['session-1', 'session-2'])
  })

  it('resolves missing hook transcript paths and distinguishes absent native history from empty content', async () => {
    const home = await newHome()
    await save(transcript(home), [user, reply])
    const session = await importedSession(home)
    delete session.transcriptPath
    const runtime = contents(home, session)
    expect((await runtime.list(inputFor(session))).data?.format).toBe('jsonl')
    await rm(transcript(home))
    const missing = await runtime.list(inputFor(session))
    expect(missing.data?.format).toBe('events')
    expect(missing.data?.unsupportedReason).toContain('transcript store')
  })

  it('uses the documented CLI workspace cache for exact conversation restore', async () => {
    const home = await newHome()
    await save(transcript(home, 'antigravity-cli'), [user, reply])
    const cache = join(home, '.gemini', 'antigravity-cli', 'cache', 'last_conversations.json')
    await mkdir(dirname(cache), { recursive: true })
    await writeFile(cache, JSON.stringify({ '/work/my app': 'session-1' }))
    const session = await importedSession(home)
    expect(session.cwd).toBe('/work/my app')
    expect(session.resumeCommand).toBe("cd '/work/my app' && agy --conversation 'session-1'")
  })
})

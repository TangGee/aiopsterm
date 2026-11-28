import { join } from 'path'

export const antigravityHistoryRoots = (home: string) =>
  ['antigravity', 'antigravity-ide', 'antigravity-cli'].map((variant) => ({
    path: join(home, '.gemini', variant),
    cli: variant === 'antigravity-cli'
  }))

export const antigravityTranscriptPaths = (root: string, sessionId: string) => {
  const logs = join(root, 'brain', sessionId, '.system_generated', 'logs')
  return [join(logs, 'transcript.jsonl'), join(logs, 'transcript_full.jsonl')]
}

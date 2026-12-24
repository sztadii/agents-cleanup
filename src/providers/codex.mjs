import { homedir } from 'node:os'
import { join } from 'node:path'
import { cleanSessions, list, transcript, uuid } from '../sessions.mjs'

export function cleanCodex(context) {
  const dir = process.env.CODEX_HOME || join(homedir(), '.codex')
  cleanSessions({ name: 'codex', dir, transcripts, related }, context)
}

function* transcripts(home) {
  for (const dir of ['sessions', 'archived_sessions']) yield* rollouts(join(home, dir))
}

function* rollouts(dir) {
  for (const file of list(dir)) {
    if (file.isDirectory()) yield* rollouts(join(dir, file.name))
    else if (file.name.startsWith('rollout-') && file.name.endsWith('.jsonl')) {
      const id = file.name.slice(-42, -6)
      if (uuid.test(id) && file.name.endsWith(`-${id}.jsonl`)) yield transcript(file, id)
    }
  }
}

function related(home, { id }) {
  const files = [join(home, 'tui-thread-reference-capabilities', id)]
  const pattern = new RegExp(`^${id}(?:\\.\\d+)?\\.sh$`)
  for (const file of list(join(home, 'shell_snapshots'))) {
    if (pattern.test(file.name)) files.push(join(file.parentPath, file.name))
  }
  return { files }
}

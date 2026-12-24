import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { cleanSessions, list, transcript, uuid } from '../sessions.mjs'

export function cleanClaude(context) {
  const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  cleanSessions({ name: 'claude', dir, transcripts, related }, context)
}

function* transcripts(home) {
  for (const project of list(join(home, 'projects'))) {
    if (!project.isDirectory()) continue
    for (const file of list(join(project.parentPath, project.name))) {
      const id = file.name.slice(0, -6)
      if (file.name.endsWith('.jsonl') && uuid.test(id)) yield transcript(file, id)
    }
  }
}

function related(home, { id, path }) {
  const project = dirname(path)
  const session = join(project, id)
  return {
    files: [
      join(home, 'debug', `${id}.txt`),
      join(session, 'custom-title.json'),
      join(project, `${id}.desktop-released.json`),
    ],
    directories: [
      join(home, 'file-history', id),
      join(home, 'session-env', id),
      join(session, 'subagents'),
      join(session, 'tool-results'),
    ],
  }
}

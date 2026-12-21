import { lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

export function sessionFiles({ home, isCodex }, { id, path, projects }) {
  const paths = isCodex ? codexPaths(home, id) : claudePaths(home, id, projects ?? [dirname(path)])
  const entries = []
  for (const path of paths) {
    const entry = inspect(path)
    if (!entry) continue
    const directory = !isCodex && !path.endsWith('.txt') && !path.endsWith('.json')
    if (entry.directory !== directory) throw Error(`Unexpected session path type: ${path}`)
    collect(entry, entries)
  }
  return entries
}

function names(dir) {
  return inspect(dir)?.directory ? readdirSync(dir) : []
}

export function orphanCandidates({ home, isCodex }) {
  const candidates = new Map()
  function add(id, project) {
    if (!uuid.test(id)) return
    if (!candidates.has(id)) candidates.set(id, { id, projects: new Set() })
    if (project) candidates.get(id).projects.add(project)
  }
  if (isCodex) {
    for (const name of names(join(home, 'shell_snapshots')))
      add(name.replace(/(?:\.\d+)?\.sh$/, ''))
    for (const name of names(join(home, 'tui-thread-reference-capabilities'))) add(name)
  } else {
    for (const dir of ['file-history', 'session-env'])
      for (const name of names(join(home, dir))) add(name)
    for (const name of names(join(home, 'debug'))) add(name.replace(/\.txt$/, ''))
    for (const dir of names(join(home, 'projects'))) {
      const project = join(home, 'projects', dir)
      for (const name of names(project)) add(name.replace(/\.desktop-released\.json$/, ''), project)
    }
  }
  return candidates.values()
}

export function claudeSnapshots(home) {
  const dir = join(home, 'shell-snapshots')
  return names(dir)
    .filter((name) => /^snapshot-(?:bash|zsh)-[a-z0-9]{12}\.sh$/i.test(name))
    .map((name) => inspect(join(dir, name)))
    .filter((entry) => entry && !entry.directory)
}

export function rolloutIds(home) {
  const ids = new Set()
  function scan(dir) {
    if (!inspect(dir)?.directory) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw Error(`Cannot verify linked rollout: ${entry.name}`)
      if (entry.isDirectory()) scan(join(dir, entry.name))
      else if (entry.name.endsWith('.jsonl')) ids.add(entry.name.slice(-42, -6))
    }
  }
  for (const dir of ['sessions', 'archived_sessions']) scan(join(home, dir))
  return ids
}

export function removeSessionFiles(entries) {
  for (const entry of entries) {
    const current = inspect(entry.path)
    if (!current) continue
    if (
      current.dev !== entry.dev ||
      current.ino !== entry.ino ||
      current.directory !== entry.directory
    )
      throw Error(`Replaced session path: ${entry.path}`)
    if (entry.directory) {
      rmdirSync(entry.path)
    } else {
      if (!isDeepStrictEqual(entry, current)) throw Error(`Changed session file: ${entry.path}`)
      unlinkSync(entry.path)
    }
  }
}

function codexPaths(home, id) {
  const snapshots = join(home, 'shell_snapshots')
  const paths = [join(home, 'tui-thread-reference-capabilities', id)]
  if (inspect(snapshots)?.directory) {
    const pattern = new RegExp(`^${id}(?:\\.\\d+)?\\.sh$`)
    for (const name of readdirSync(snapshots)) {
      if (pattern.test(name)) paths.push(join(snapshots, name))
    }
  }
  return paths
}

function claudePaths(home, id, projects) {
  const paths = [
    join(home, 'file-history', id),
    join(home, 'session-env', id),
    join(home, 'debug', `${id}.txt`),
  ]
  for (const project of projects) {
    const session = join(project, id)
    paths.push(
      join(session, 'subagents'),
      join(session, 'tool-results'),
      join(session, 'custom-title.json'),
      join(project, `${id}.desktop-released.json`),
    )
  }
  return paths
}

function collect(entry, entries) {
  const { path } = entry
  if (entry.directory) {
    for (const child of readdirSync(path).sort()) {
      const nested = inspect(join(path, child))
      if (!nested || nested.dev !== entry.dev) throw Error(`Unexpected session path: ${path}`)
      collect(nested, entries)
    }
  }
  entries.push(entry)
}

function inspect(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return
  if (realpathSync(path) !== path || (!stat.isDirectory() && !stat.isFile()))
    throw Error(`Unsafe session path: ${path}`)
  const { dev, ino, size, mtimeMs, ctimeMs } = stat
  return { path, dev, ino, size, mtimeMs, ctimeMs, directory: stat.isDirectory() }
}

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, realpathSync, statSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual, styleText } from 'node:util'
import {
  claudeSnapshots,
  orphanCandidates,
  removeSessionFiles,
  rolloutIds,
  sessionFiles,
  uuid,
} from './session-files.mjs'

export function cleanSessions(provider, context) {
  const {
    attempt,
    report,
    opt: { apply, hard },
  } = context
  const profile = openProfile(provider)
  if (!existsSync(profile.home)) return report('Profile not found', profile.home)
  profile.home = realpathSync(profile.home)
  const items = profile.inventory(profile.home)
  if (apply && items.length) checkSupport(profile)
  if (hard) context.section('Previously orphaned files', () => cleanOrphans(profile, context))
  const planned = new Set()
  context.section('Sessions and related files', () => {
    const byId = Map.groupBy(items, (item) => item.id)
    for (const item of deletionOrder(items, planned)) {
      attempt(() => {
        if (planSession(profile, item, byId, context)) planned.add(item.id)
      })
    }
  })
}

function planSession(profile, item, byId, { old, report, action }) {
  const { id, path, updated } = item
  if (!uuid.test(id) || realpathSync(path) !== path) return false
  if (byId.get(id).length !== 1) throw Error(`Ambiguous session ${id}`)
  const stat = statSync(path)
  if (!stat.isFile() || !old(Math.max(updated, stat.mtimeMs))) return false

  const entries = sessionFiles(profile, item)
  const files = entries.filter((entry) => !entry.directory)
  if (files.some((file) => !old(file.mtimeMs))) {
    report('Kept recently updated session', id)
    return false
  }
  const bytes = files.reduce((total, file) => total + file.size, stat.size)
  const suffix = files.length
    ? ` + ${files.length} related file${files.length === 1 ? '' : 's'}`
    : ''
  action(
    `delete ${profile.provider} session ${id}${suffix} (${bytes} bytes total)`,
    () => removeSession(profile, item, stat, entries),
    [path, ...files.map((file) => file.path)],
    [updated, stat.dev, stat.ino, stat.mtimeMs, stat.ctimeMs, entries, item.children],
  )
  return true
}

function* deletionOrder(items, planned) {
  // A retained subagent must also protect every ancestor.
  let pending = items
  while (pending.length) {
    const blocked = []
    for (const item of pending) {
      if (item.children?.some((id) => !planned.has(id))) blocked.push(item)
      else yield item
    }
    if (blocked.length === pending.length) break
    pending = blocked
  }
}

function openProfile(provider) {
  const isCodex = provider === 'codex'
  const home = resolve(
    isCodex
      ? process.env.CODEX_HOME || join(homedir(), '.codex')
      : process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
  )
  const inventory = isCodex ? codex : claude
  return { provider, isCodex, home, inventory }
}

function checkSupport({ isCodex }) {
  if (
    isCodex &&
    !execFileSync('codex', ['delete', '--help'], { encoding: 'utf8' }).includes('--force')
  )
    throw Error('Unsupported codex delete')
}

function removeSession(profile, item, stat, entries) {
  verifySession(profile, item, stat, entries)
  if (profile.isCodex) deleteCodexSession(profile, item.id)
  else unlinkSync(item.path)
  if (existsSync(item.path)) throw Error(`Transcript remains ${item.path}`)
  if (entries.length) removeRelatedFiles(item, entries)
}

function verifySession(profile, item, stat, entries) {
  const { inventory, home } = profile
  const { id, path, updated } = item
  requireIdle()
  const matches = inventory(home, id)
  const fresh = matches[0]
  const now = statSync(path)
  if (
    matches.length !== 1 ||
    fresh.children?.length ||
    fresh.path !== path ||
    !isDeepStrictEqual(entries, sessionFiles(profile, item)) ||
    fresh.updated !== updated ||
    now.ino !== stat.ino ||
    now.mtimeMs !== stat.mtimeMs ||
    now.ctimeMs !== stat.ctimeMs ||
    realpathSync(path) !== path
  )
    throw Error(`Session changed ${id}`)
}

function deleteCodexSession({ home }, id) {
  execFileSync('codex', ['delete', '--force', id], {
    env: { ...process.env, CODEX_HOME: home },
    stdio: 'pipe',
  })
  if (read(stateDatabase(home), 'SELECT 1 FROM threads WHERE id = ?', id).length)
    throw Error(`Session remains ${id}`)
}

function removeRelatedFiles(item, entries) {
  const { id } = item
  try {
    requireIdle()
    removeSessionFiles(entries)
  } catch (error) {
    throw Error(`Session ${id} deleted, related file cleanup incomplete: ${error.message}`)
  }
}

function protectedIds({ home, isCodex }) {
  if (!isCodex) return new Set(claude(home).map((item) => item.id))
  const ids = rolloutIds(home)
  for (const row of read(stateDatabase(home), 'SELECT id FROM threads')) ids.add(row.id)
  return ids
}

function cleanOrphans(profile, { action, attempt, old }) {
  const protectedSessions = protectedIds(profile)
  function plan(item, entries) {
    const { id } = item
    const files = entries.filter((entry) => !entry.directory)
    if (!files.length || files.some((file) => !old(file.mtimeMs))) return
    const label = id ?? 'shell snapshots'
    const count = `${files.length} file${files.length === 1 ? '' : 's'}`
    action(
      `delete orphaned ${profile.provider} ${label} (${count})`,
      () => removeOrphanFiles(profile, item, entries),
      files.map((file) => file.path),
      entries,
    )
  }
  for (const item of orphanCandidates(profile)) {
    if (!protectedSessions.has(item.id)) attempt(() => plan(item, sessionFiles(profile, item)))
  }
  if (!profile.isCodex && !protectedSessions.size)
    plan(
      {},
      claudeSnapshots(profile.home).filter((entry) => old(entry.mtimeMs)),
    )
}

function removeOrphanFiles(profile, item, entries) {
  const { id } = item
  requireIdle()
  const current = protectedIds(profile)
  if (id ? current.has(id) : current.size)
    throw Error(`Session became active: ${id ?? 'shell snapshots'}`)
  if (id && !isDeepStrictEqual(entries, sessionFiles(profile, item)))
    throw Error(`Session files changed: ${id}`)
  removeSessionFiles(entries)
}

function stateDatabase(home) {
  const databases = readdirSync(home).filter((file) => /^state_\d+\.sqlite$/.test(file))
  if (databases.length !== 1) throw Error('Cannot identify Codex state database')
  return join(home, databases[0])
}

function codex(home, target) {
  const db = stateDatabase(home)
  return read(
    db,
    `SELECT id, rollout_path AS path, updated_at * 1000 AS updated,
      (SELECT json_group_array(child_thread_id ORDER BY child_thread_id)
       FROM thread_spawn_edges WHERE parent_thread_id = threads.id) AS children
    FROM threads
    WHERE ${target ? 'id = ? AND' : ''} is_pinned = 0 AND attached_thread_parent_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM threads child WHERE child.attached_thread_parent_id = threads.id)`,
    ...(target ? [target] : []),
  )
    .map((row) => ({ ...row, children: JSON.parse(row.children) }))
    .filter(
      ({ id, path }) =>
        path.endsWith(`-${id}.jsonl`) &&
        ['sessions', 'archived_sessions'].some((dir) => path.startsWith(join(home, dir) + sep)),
    )
}

function claude(home, target) {
  const projects = join(home, 'projects')
  const items = []
  if (!existsSync(projects)) return items
  for (const dir of readdirSync(projects, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue
    const project = join(projects, dir.name)
    if (target) {
      const path = join(project, `${target}.jsonl`)
      if (existsSync(path)) items.push({ id: target, path, updated: 0 })
      continue
    }
    for (const file of readdirSync(project, { withFileTypes: true })) {
      if (!file.name.endsWith('.jsonl')) continue
      if (!file.isFile()) throw Error(`Unexpected Claude transcript: ${file.name}`)
      const id = file.name.slice(0, -6)
      if (uuid.test(id)) items.push({ id, path: join(project, file.name), updated: 0 })
    }
  }
  return items
}

function read(path, sql, ...params) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return db.prepare(sql).all(...params)
  } finally {
    db.close()
  }
}

export function requireIdle() {
  const running = []
  for (const name of ['codex', 'claude']) {
    const result = spawnSync('pgrep', ['-x', '-u', String(process.getuid()), name], {
      encoding: 'utf8',
    })
    if (result.error) throw result.error
    if (result.status === 1) continue
    if (result.status !== 0)
      throw Error(`Cannot check running ${name} processes: ${result.stderr.trim()}`)
    const label = name === 'codex' ? 'Codex' : 'Claude Code'
    running.push(`  • ${label} (PID ${result.stdout.trim().split(/\s+/).join(', ')})`)
  }
  if (running.length)
    throw Error(
      [
        styleText('yellow', '⚠ Cleanup stopped. These processes are still running:'),
        ...running,
        'Close the sessions or stop the listed processes, then run cleanup again.',
      ].join('\n'),
    )
}

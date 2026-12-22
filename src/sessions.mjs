import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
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
    opt: { apply, hardcore, soft },
  } = context
  const profile = openProfile(provider)
  if ((hardcore || soft) && !existsSync(profile.home))
    return report('Profile not found', profile.home)
  profile.home = realpathSync(profile.home)
  const items = profile.inventory(profile.home)
  if (apply && items.length) checkSupport(profile)
  const open = items.length || hardcore || profile.isCodex ? openFiles() : new Set()
  if (hardcore)
    context.section('Previously orphaned files', () => cleanOrphans(profile, open, context))
  const planned = new Set()
  context.section('Sessions and related files', () => {
    const byId = Map.groupBy(items, (item) => item.id)
    for (const item of deletionOrder(items, planned)) {
      attempt(() => {
        if (planSession(profile, item, byId, open, context)) planned.add(item.id)
      })
    }
  })
  if (profile.isCodex) attempt(() => planCatalogCleanup(profile, planned, open, context))
}

function planSession(profile, item, byId, open, { old, report, action }) {
  const { id, path, updated } = item
  if (!uuid.test(id) || realpathSync(path) !== path) return false
  if (byId.get(id).length !== 1) throw Error(`Ambiguous session ${id}`)
  const stat = statSync(path)
  if (!stat.isFile() || !old(Math.max(updated, stat.mtimeMs))) return false

  const entries = sessionFiles(profile, item)
  if (inUse(open, profile, item, stat, entries)) {
    report('Kept active session', id)
    return false
  }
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
  if (entries.length) removeRelatedFiles(profile, item, stat, entries)
}

function verifySession(profile, item, stat, entries) {
  const { inventory, home } = profile
  const { id, path, updated } = item
  const open = openFiles()
  const matches = inventory(home).filter((row) => row.id === id)
  const fresh = matches[0]
  if (inUse(open, profile, item, stat, entries)) throw Error(`Session became active ${id}`)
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

function deleteCodexSession({ home, inventory }, id) {
  execFileSync('codex', ['delete', '--force', id], {
    env: { ...process.env, CODEX_HOME: home },
    stdio: 'pipe',
  })
  if (inventory(home).some((row) => row.id === id)) throw Error(`Session remains ${id}`)
}

function removeRelatedFiles(profile, item, stat, entries) {
  const { home, isCodex } = profile
  const { id } = item
  try {
    const busy = inUse(openFiles(), profile, item, stat, entries)
    const active = isCodex ? activeCodexSessions(home) : activeClaudeSessions(home)
    if (busy || active.has(id)) throw Error('Session files became active')
    removeSessionFiles(entries)
  } catch (error) {
    throw Error(`Session ${id} deleted, related file cleanup incomplete: ${error.message}`)
  }
}

function protectedIds({ home, isCodex }) {
  if (!isCodex) {
    const active = activeClaudeSessions(home)
    for (const item of claude(home, new Set())) active.add(item.id)
    return active
  }
  const ids = activeCodexSessions(home)
  for (const row of read(stateDatabase(home), 'SELECT id FROM threads')) ids.add(row.id)
  for (const id of rolloutIds(home)) ids.add(id)
  return ids
}

function catalogProtection(profile) {
  const ids = protectedIds(profile)
  for (const file of readdirSync(profile.home)) {
    if (!/^thread_history_\d+\.sqlite$/.test(file)) continue
    const sql = 'SELECT thread_id FROM thread_turns UNION SELECT thread_id FROM thread_items'
    for (const row of read(join(profile.home, file), sql)) ids.add(row.thread_id)
  }
  return ids
}

function planCatalogCleanup(profile, planned, open, { action, old, section }) {
  const path = join(profile.home, 'sqlite', 'codex.db')
  const rows = readCatalogEntries(path)
  if (!rows.length) return
  const protectedSessions = catalogProtection(profile)
  const candidates = rows.filter(
    ({ id, updated }) =>
      uuid.test(id) &&
      old(updated * 1000) &&
      (planned.has(id) || (!protectedSessions.has(id) && !inUse(open, profile, { id }, null, []))),
  )
  if (!candidates.length) return
  section('Codex desktop catalog', () => {
    action(
      `mark ${candidates.length} missing local sessions in the desktop catalog`,
      () => markMissingCatalogEntries(profile, path, candidates),
      [path],
      candidates,
    )
  })
}

function readCatalogEntries(path) {
  if (!existsSync(path)) return []
  if (realpathSync(path) !== path) throw Error('Cannot verify Codex desktop catalog path')
  const table = read(
    path,
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_thread_catalog'",
  )
  if (!table.length) return []
  return read(
    path,
    `SELECT thread_id AS id, observation_sequence AS seq, source_updated_at AS updated
    FROM local_thread_catalog WHERE host_id = 'local' AND missing_candidate = 0 ORDER BY thread_id`,
  )
}

function markMissingCatalogEntries(profile, path, candidates) {
  if (realpathSync(path) !== path) throw Error('Codex desktop catalog path changed')
  const db = new DatabaseSync(path)
  try {
    const busy = openFiles()
    db.exec('BEGIN IMMEDIATE')
    const current = catalogProtection(profile)
    // Keep the row so the desktop app can rediscover the session if it returns.
    const mark = db.prepare(`UPDATE local_thread_catalog SET missing_candidate = 1
    WHERE host_id = 'local' AND thread_id = ? AND observation_sequence = ?
    AND source_updated_at = ? AND missing_candidate = 0`)
    for (const { id, seq, updated } of candidates) {
      if (!current.has(id) && !inUse(busy, profile, { id }, null, [])) mark.run(id, seq, updated)
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

function cleanOrphans(profile, open, { action, attempt, old, report }) {
  const protectedSessions = protectedIds(profile)
  function plan(item, entries) {
    const { id } = item
    const files = entries.filter((entry) => !entry.directory)
    if (!files.length || files.some((file) => !old(file.mtimeMs))) return
    const label = id ?? 'shell snapshots'
    if (inUse(open, profile, item, null, entries)) return report('Kept busy files', label)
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
  const busy = inUse(openFiles(), profile, item, null, entries)
  const current = protectedIds(profile)
  if (busy || (id ? current.has(id) : current.size))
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

function codex(home) {
  const db = stateDatabase(home)
  const active = activeCodexSessions(home)
  return read(
    db,
    `SELECT id, rollout_path AS path, updated_at * 1000 AS updated,
      (SELECT json_group_array(child_thread_id ORDER BY child_thread_id)
       FROM thread_spawn_edges WHERE parent_thread_id = threads.id) AS children
    FROM threads
    WHERE is_pinned = 0 AND attached_thread_parent_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM threads child WHERE child.attached_thread_parent_id = threads.id)`,
  )
    .map((row) => ({ ...row, children: JSON.parse(row.children) }))
    .filter(
      ({ id, path }) =>
        !active.has(id) &&
        path.endsWith(`-${id}.jsonl`) &&
        ['sessions', 'archived_sessions'].some((dir) => path.startsWith(join(home, dir) + sep)),
    )
}

function activeCodexSessions(home) {
  const desktop = join(home, 'sqlite', 'codex.db')
  const turns = lstatSync(desktop, { throwIfNoEntry: false })
    ? read(desktop, 'SELECT thread_id FROM active_chat_turns')
    : []
  return new Set([process.env.CODEX_THREAD_ID, ...turns.map((row) => row.thread_id)])
}

function activeClaudeSessions(home) {
  const registry = join(home, 'sessions')
  const active = new Set()
  if (process.env.CLAUDE_CODE_SESSION_ID) active.add(process.env.CLAUDE_CODE_SESSION_ID)
  if (!existsSync(registry)) return active
  for (const name of readdirSync(registry)) {
    if (!name.endsWith('.json')) continue
    let record
    try {
      record = JSON.parse(readFileSync(join(registry, name), 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }
    const pid = record.pid ?? Number(name.slice(0, -5))
    if (Number.isSafeInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0)
      } catch (error) {
        if (error.code === 'ESRCH') continue
        if (error.code !== 'EPERM') throw error
      }
    }
    if (!uuid.test(record.sessionId)) throw Error(`Cannot identify Claude session in ${name}`)
    active.add(record.sessionId)
  }
  return active
}

function claude(home, active = activeClaudeSessions(home)) {
  const projects = join(home, 'projects')
  const items = []
  if (!existsSync(projects)) return items
  for (const dir of readdirSync(projects, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue
    const project = join(projects, dir.name)
    for (const file of readdirSync(project, { withFileTypes: true })) {
      if (!file.name.endsWith('.jsonl')) continue
      if (!file.isFile()) throw Error(`Unexpected Claude transcript: ${file.name}`)
      const id = file.name.slice(0, -6)
      if (uuid.test(id) && !active.has(id))
        items.push({ id, path: join(project, file.name), updated: 0 })
    }
  }
  return items
}

function read(path, sql) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return db.prepare(sql).all()
  } finally {
    db.close()
  }
}

function inUse(open, profile, item, stat, entries) {
  const busy = ({ dev, ino }) => open.has(`${dev.toString(16)}:${ino}`)
  if ((stat && busy(stat)) || entries.some(busy)) return true
  if (!profile.isCodex) return false
  const lock = statSync(join(profile.home, 'thread-writer-locks', `${item.id}.lock`), {
    throwIfNoEntry: false,
  })
  return lock && busy(lock)
}

function openFiles() {
  const output = execFileSync('lsof', ['-nP', '-u', String(process.getuid()), '-F0fDi'], {
    encoding: 'utf8',
    maxBuffer: 64 << 20,
  })
  const files = new Set()
  for (const [, device, inode] of output.matchAll(/\0D0x([\da-f]+)\0i(\d+)\0/gi)) {
    files.add(`${device.toLowerCase()}:${inode}`)
  }
  const cwd = statSync('.')
  if (!files.has(`${cwd.dev.toString(16)}:${cwd.ino}`)) throw Error('Cannot verify open files')
  return files
}

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../cleanup.mjs', import.meta.url))
const ids = Array.from({ length: 5 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`)
test('Claude deletes only old transcripts', (t) => {
  const { home, run } = fixture(t)
  const dir = join(home, 'claude-profile', 'projects', 'example')
  mkdirSync(dir, { recursive: true })
  const [old, fresh, other] = [ids[0], ids[1], 'unrelated'].map((name) =>
    join(dir, `${name}.jsonl`),
  )
  for (const path of [old, fresh, other]) writeFileSync(path, '')
  const now = Date.now() / 1000
  const day = 86400
  for (const path of [old, other]) utimesSync(path, now, now - 7 * day)
  utimesSync(fresh, now, now - 6 * day)
  assert.match(run('--claude'), /1 planned/)
  assert.ok(existsSync(old))
  run('--claude', '--apply')
  assert.ok(!existsSync(old) && existsSync(fresh) && existsSync(other))
})

test('Claude keeps registered sessions and cleans inactive sessions in the same project', (t) => {
  const { home, run } = fixture(t)
  const registry = join(home, 'claude-profile', 'sessions')
  const project = join(home, 'claude-profile', 'projects', 'example')
  mkdirSync(registry, { recursive: true })
  mkdirSync(project, { recursive: true })
  const files = ids.slice(0, 3).map((id) => join(project, `${id}.jsonl`))
  for (const file of files) writeFileSync(file, '')
  for (const [index, pid] of [process.pid, process.ppid].entries())
    writeFileSync(join(registry, `${pid}.json`), JSON.stringify({ pid, sessionId: ids[index] }))
  assert.match(run('--claude', '--days', '0'), /1 planned/)
  assert.match(run('--claude', '--days', '0', '--apply'), /1 completed/)
  assert.deepEqual(files.map(existsSync), [true, true, false])
})

test('hardcore cleans inactive sessions alongside an active Codex turn', (t) => {
  const { home, run } = fixture(t)
  const files = createCodexProfile(home)
  const snapshot = join(home, 'shell_snapshots', `${ids[0]}.sh`)
  const transcript = join(home, 'claude-profile', 'projects', 'example', `${ids[0]}.jsonl`)
  for (const path of [snapshot, transcript]) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, '')
  }
  assert.match(run('--hardcore'), /2 planned/)
  for (const dir of ['projects', 'company-xyz']) mkdirSync(join(home, dir))
  const args = ['--hardcore', '--repos-dir', 'projects', '--repos-dir', 'company-xyz']
  const preview = run(...args)
  assert.match(preview, /2 planned/)
  assert.equal(preview.match(/delete codex session/g)?.length, 1)
  assert.equal(preview.match(/delete claude session/g)?.length, 1)
  assert.match(run(...args, '--apply'), /2 completed/)
  assert.deepEqual(files.map(existsSync), [false, true, true, true, true])
  assert.ok(!existsSync(snapshot))
  assert.ok(!existsSync(transcript))
})

test('CLI-only Codex cleans inactive sessions and protects open transcripts', (t) => {
  const { home, run } = fixture(t)
  const files = createCodexProfile(home)
  rmSync(join(home, 'sqlite'), { recursive: true })
  const fd = openSync(files[1], 'r')
  try {
    assert.match(run('--codex', '--days', '0'), /1 planned/)
    assert.match(run('--codex', '--days', '0', '--apply'), /1 completed/)
    assert.deepEqual(files.map(existsSync), [false, true, true, true, true])
    assert.ok(!existsSync(join(home, 'sqlite')))
  } finally {
    closeSync(fd)
  }
})

test('an invalid Codex desktop database blocks session deletion', (t) => {
  const { home, run } = fixture(t)
  const files = createCodexProfile(home)
  writeFileSync(join(home, 'sqlite', 'codex.db'), 'invalid database')
  assert.throws(() => run('--codex', '--days', '0', '--apply'), /not a database/)
  assert.ok(files.every(existsSync))
})

test('Codex protects attached threads, their parents, active and pinned threads', (t) => {
  const { home, run } = fixture(t)
  const files = createCodexProfile(home)
  assert.match(run('--codex', '--days', '0'), /1 planned/)
  run('--codex', '--days', '0', '--apply')
  assert.deepEqual(files.map(existsSync), [false, true, true, true, true])
})

for (const mode of ['--codex', '--soft', '--hardcore']) {
  test(`${mode} previews and deletes nested Codex subagents before their parents`, (t) => {
    const { home, run } = fixture(t)
    const files = createCodexProfile(home)
    const db = new DatabaseSync(join(home, 'state_5.sqlite'))
    db.exec('UPDATE threads SET attached_thread_parent_id = NULL')
    db.prepare('INSERT INTO thread_spawn_edges VALUES (?, ?)').run(ids[0], ids[2])
    db.close()

    const old = new Date(Date.now() - 8 * 86400000)
    for (const file of files) utimesSync(file, old, old)
    const preview = run(mode)
    assert.deepEqual(
      [...preview.matchAll(/delete codex session (\S+)/g)].map((m) => m[1]),
      [ids[4], ids[2], ids[0]],
    )
    assert.ok(files.every(existsSync))
    assert.match(run(mode, '--apply'), /3 completed/)
    assert.deepEqual(files.map(existsSync), [false, true, false, true, false])
    assert.match(run(mode), /0 planned/)
  })
}

test('soft keeps the parent of a recent subagent until both are old enough', (t) => {
  const { home, run } = fixture(t)
  const files = createCodexProfile(home)
  const db = new DatabaseSync(join(home, 'state_5.sqlite'))
  db.exec('UPDATE threads SET attached_thread_parent_id = NULL')
  db.close()
  const old = new Date(Date.now() - 8 * 86400000)
  utimesSync(files[2], old, old)
  assert.match(run('--soft'), /0 planned/)
  utimesSync(files[4], old, old)
  assert.match(run('--soft'), /2 planned/)
  assert.match(run('--soft', '--apply'), /2 completed/)
  assert.deepEqual(files.map(existsSync), [true, true, false, true, false])
})

test('hardcore keeps a parent when one subagent is active', (t) => {
  const { home, run } = fixture(t)
  const files = createCodexProfile(home)
  const db = new DatabaseSync(join(home, 'state_5.sqlite'))
  const edge = db.prepare('INSERT INTO thread_spawn_edges VALUES (?, ?)')
  edge.run(ids[0], ids[1])
  edge.run(ids[0], ids[2])
  db.exec('UPDATE threads SET attached_thread_parent_id = NULL')
  db.close()
  assert.match(run('--hardcore'), /2 planned/)
  assert.match(run('--hardcore', '--apply'), /2 completed/)
  assert.deepEqual(files.map(existsSync), [true, true, false, true, false])
})

test('soft removes stale sessions and skips missing profiles', (t) => {
  const { home, run } = fixture(t, { claudeOnly: true })
  const dir = join(home, 'claude-profile', 'projects', 'example')
  mkdirSync(dir, { recursive: true })
  const files = ids.slice(0, 2).map((id) => join(dir, `${id}.jsonl`))
  for (const file of files) writeFileSync(file, '')
  const old = new Date(Date.now() - 8 * 86400000)
  utimesSync(files[0], old, old)
  assert.match(run('--soft'), /1 planned/)
  run('--soft', '--apply')
  assert.deepEqual(files.map(existsSync), [false, true])
})

test('hardcore includes both profiles, respects age and preserves protected sessions', (t) => {
  const { home, run } = fixture(t)
  const files = createCodexProfile(home)
  const dir = join(home, 'claude-profile', 'projects', 'example')
  mkdirSync(dir, { recursive: true })
  const transcript = join(dir, `${ids[0]}.jsonl`)
  writeFileSync(transcript, '')
  assert.match(run('--hardcore', '--days', '30'), /0 planned/)
  assert.match(run('--hardcore'), /2 planned/)
  assert.ok(existsSync(files[0]) && existsSync(transcript))
  run('--hardcore', '--apply')
  assert.ok(!existsSync(transcript))
  assert.deepEqual(files.map(existsSync), [false, true, true, true, true])
})

test('Claude removes only known session files and respects their age', (t) => {
  const { home, run } = fixture(t)
  const profile = join(home, 'claude-profile')
  const project = join(profile, 'projects', 'example')
  const id = ids[0]
  const transcript = join(project, `${id}.jsonl`)
  const related = [
    join(project, id, 'subagents', 'agent-test.jsonl'),
    join(project, id, 'tool-results', 'output.txt'),
    join(project, id, 'custom-title.json'),
    join(project, `${id}.desktop-released.json`),
    join(profile, 'file-history', id, 'starter.json'),
    join(profile, 'session-env', id, 'starter'),
    join(profile, 'debug', `${id}.txt`),
  ]
  const keep = [join(project, id, 'notes.txt'), join(profile, 'debug', `${ids[1]}.txt`)]
  for (const file of [transcript, ...related, ...keep]) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'a')
  }
  utimesSync(transcript, 1, 1)
  assert.match(run('--claude'), /0 planned/)
  for (const file of related) utimesSync(file, 1, 1)
  assert.match(run('--claude'), /7 related files .8 bytes total/)
  assert.ok(related.every(existsSync))
  run('--claude', '--apply')
  assert.ok(![transcript, ...related].some(existsSync))
  assert.ok(keep.every(existsSync))
})

test('Claude refuses linked tool results before removing a transcript', (t) => {
  const { home, run } = fixture(t)
  const project = join(home, 'claude-profile', 'projects', 'example')
  const transcript = join(project, `${ids[0]}.jsonl`)
  mkdirSync(join(project, ids[0]), { recursive: true })
  writeFileSync(transcript, '')
  symlinkSync(home, join(project, ids[0], 'tool-results'))
  assert.throws(() => run('--claude', '--days', '0', '--apply'))
  assert.ok(existsSync(transcript))
})

test('Codex removes exact session snapshots only after successful deletion', (t) => {
  const { home, run } = fixture(t)
  const files = createCodexProfile(home)
  const snapshots = join(home, 'shell_snapshots')
  mkdirSync(snapshots)
  const owned = join(snapshots, `${ids[0]}.123.sh`)
  const keep = [join(snapshots, `${ids[1]}.123.sh`), join(snapshots, `${ids[0]}.notes.sh`)]
  for (const path of [owned, ...keep]) writeFileSync(path, '')
  assert.match(run('--codex', '--days', '0'), /1 related file/)
  run('--codex', '--days', '0', '--apply')
  assert.ok(!existsSync(files[0]) && !existsSync(owned))
  assert.ok(keep.every(existsSync))
})

test('failed Codex deletion preserves the transcript and related files', (t) => {
  const { home, run } = fixture(t)
  const files = createCodexProfile(home)
  const directory = join(home, 'tui-thread-reference-capabilities')
  mkdirSync(directory)
  const related = join(directory, ids[0])
  writeFileSync(related, 'data')
  writeFileSync(
    join(home, 'codex'),
    '#!/bin/sh\nif [ "$2" = "--help" ]; then echo --force; exit 0; fi\nexit 1\n',
  )
  run('--codex', '--days', '0')
  assert.throws(() => run('--codex', '--days', '0', '--apply'))
  assert.ok(existsSync(files[0]) && existsSync(related))
})

test('hardcore preserves entire sessions with open transcripts, related files or writer locks', (t) => {
  const { home, run } = fixture(t)
  const transcripts = createCodexProfile(home)
  const project = join(home, 'claude-profile', 'projects', 'example')
  const transcript = join(project, `${ids[0]}.jsonl`)
  const result = join(project, ids[0], 'tool-results', 'result.txt')
  const lock = join(home, 'thread-writer-locks', `${ids[0]}.lock`)
  for (const file of [transcript, result, lock]) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'data')
  }
  const handles = [result, lock].map((path) => openSync(path, 'r'))
  try {
    const preview = run('--hardcore')
    assert.match(preview, /Codex\n {2}No changes\n\nClaude Code\n {2}No changes\n\n0 planned/)
    assert.doesNotMatch(preview, /Previously orphaned files|Sessions and related files/)
    assert.match(run('--hardcore', '--apply'), /0 completed/)
    assert.ok([transcripts[0], transcript, result].every(existsSync))
  } finally {
    for (const handle of handles) closeSync(handle)
  }
  const fd = openSync(transcript, 'r')
  try {
    run('--claude', '--days', '0')
    assert.match(run('--claude', '--days', '0', '--apply'), /0 completed/)
    assert.ok([transcript, result].every(existsSync))
  } finally {
    closeSync(fd)
  }
  assert.match(run('--hardcore'), /2 planned/)
})

function fixture(t, { claudeOnly = false } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'session-test-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  symlinkSync(execFileSync('which', ['lsof'], { encoding: 'utf8' }).trim(), join(home, 'lsof'))
  const env = {
    HOME: home,
    PATH: home,
    CODEX_HOME: claudeOnly ? join(home, 'absent') : home,
    CLAUDE_CONFIG_DIR: join(home, 'claude-profile'),
  }
  const run = (...args) =>
    execFileSync(process.execPath, [cli, ...args], {
      cwd: home,
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    })
  return { home, run }
}

function createCodexProfile(home) {
  mkdirSync(join(home, 'sessions'))
  mkdirSync(join(home, 'sqlite'))
  const desktop = new DatabaseSync(join(home, 'sqlite', 'codex.db'))
  desktop.exec('CREATE TABLE active_chat_turns(thread_id TEXT)')
  desktop.prepare('INSERT INTO active_chat_turns VALUES (?)').run(ids[1])
  desktop.close()
  const db = new DatabaseSync(join(home, 'state_5.sqlite'))
  db.exec(`CREATE TABLE threads(id TEXT, rollout_path TEXT, updated_at INTEGER, is_pinned INTEGER, attached_thread_parent_id TEXT);
    CREATE TABLE thread_spawn_edges(parent_thread_id TEXT, child_thread_id TEXT);`)
  db.prepare('INSERT INTO thread_spawn_edges VALUES (?, ?)').run(ids[2], ids[4])
  const files = ids.map((id, i) => {
    const path = join(home, 'sessions', `rollout-${id}.jsonl`)
    writeFileSync(path, '')
    db.prepare('INSERT INTO threads VALUES (?, ?, 1, ?, ?)').run(
      id,
      path,
      Number(i === 3),
      i === 4 ? ids[2] : null,
    )
    return path
  })
  db.close()
  writeFileSync(
    join(home, 'codex'),
    `#!${process.execPath}
const {DatabaseSync} = require('node:sqlite')
const [, , command, flag, id] = process.argv
if (command !== 'delete') process.exit(1)
if (flag === '--help') { console.log('--force'); process.exit(0) }
if (flag !== '--force' || !${JSON.stringify(ids)}.includes(id)) process.exit(1)
const db = new DatabaseSync('state_5.sqlite')
if (db.prepare('SELECT 1 FROM thread_spawn_edges WHERE parent_thread_id = ?').get(id)) process.exit(1)
db.prepare('DELETE FROM thread_spawn_edges WHERE child_thread_id = ?').run(id)
db.prepare('DELETE FROM threads WHERE id = ?').run(id)
require('node:fs').unlinkSync('sessions/rollout-' + id + '.jsonl')
`,
    { mode: 0o755 },
  )
  return files
}

test('only hardcore cleans orphaned Claude files and idle shell snapshots', (t) => {
  const { home, run } = fixture(t, { claudeOnly: true })
  const profile = join(home, 'claude-profile')
  const project = join(profile, 'projects', 'example')
  const id = ids[0]
  const orphaned = [
    join(profile, 'file-history', id, 'starter.json'),
    join(profile, 'session-env', id, 'starter'),
    join(profile, 'debug', `${id}.txt`),
    join(project, id, 'subagents', 'agent.jsonl'),
    join(project, id, 'tool-results', 'result.txt'),
    join(project, id, 'custom-title.json'),
    join(project, `${id}.desktop-released.json`),
  ]
  const snapshot = join(profile, 'shell-snapshots', 'snapshot-zsh-abcdefghijkl.sh')
  const keep = [join(project, id, 'notes.txt'), join(profile, 'shell-snapshots', 'personal.sh')]
  for (const file of [...orphaned, snapshot, ...keep]) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'a')
  }
  run('--claude', '--days', '0')
  assert.match(run('--claude', '--days', '0', '--apply'), /0 completed/)
  assert.match(run('--hardcore', '--days', '7'), /0 planned/)
  const preview = run('--hardcore')
  assert.match(preview, /Previously orphaned files[\s\S]*orphaned claude .*7 files/)
  for (const file of orphaned) assert.ok(preview.includes(file))
  assert.ok(orphaned.every(existsSync))
  const fd = openSync(orphaned[0], 'r')
  try {
    run('--hardcore')
    assert.match(run('--hardcore', '--apply'), /1 completed/)
    assert.ok(orphaned.every(existsSync))
    assert.ok(!existsSync(snapshot))
  } finally {
    closeSync(fd)
  }
  run('--hardcore')
  run('--hardcore', '--apply')
  assert.ok(!orphaned.some(existsSync))
  assert.ok(keep.every(existsSync))
})

test('Claude protects registered IDs without transcripts and snapshots while active', (t) => {
  const { home, run } = fixture(t, { claudeOnly: true })
  const profile = join(home, 'claude-profile')
  const registry = join(profile, 'sessions')
  mkdirSync(registry, { recursive: true })
  writeFileSync(join(registry, `${process.pid}.json`), JSON.stringify({ sessionId: ids[0] }))
  const keep = [
    join(profile, 'debug', `${ids[0]}.txt`),
    join(profile, 'shell-snapshots', 'snapshot-bash-abcdefghijkl.sh'),
  ]
  for (const file of keep) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'a')
  }
  run('--hardcore')
  assert.match(run('--hardcore', '--apply'), /0 completed/)
  assert.ok(keep.every(existsSync))
})

test('Codex protects indexed and unindexed sessions during orphan cleanup', (t) => {
  const { home, run } = fixture(t)
  const files = createCodexProfile(home)
  const orphan = ids[0].replace(/^0/, 'a')
  const archive = ids[0].replace(/^0/, 'b')
  const snapshots = join(home, 'shell_snapshots')
  const remove = [
    join(snapshots, `${orphan}.123.sh`),
    join(home, 'tui-thread-reference-capabilities', orphan),
  ]
  const keep = [
    join(snapshots, `${orphan}.notes.sh`),
    join(snapshots, `${ids[3]}.sh`),
    join(snapshots, `${archive}.sh`),
    join(home, 'archived_sessions', '2026', `rollout-${archive}.jsonl`),
  ]
  rmSync(files[3])
  for (const file of [...remove, ...keep]) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'data')
  }
  assert.match(run('--hardcore'), /orphaned codex .*2 files/)
  run('--hardcore', '--apply')
  assert.ok(!remove.some(existsSync))
  assert.ok(keep.every(existsSync))
})

test('a changed Claude transcript blocks the entire preview', (t) => {
  const { home, run } = fixture(t)
  const project = join(home, 'claude-profile', 'projects', 'example')
  mkdirSync(project, { recursive: true })
  const paths = ids.slice(0, 2).map((id) => join(project, `${id}.jsonl`))
  for (const path of paths) writeFileSync(path, 'first')
  assert.match(run('--claude', '--days', '0'), /2 planned/)
  writeFileSync(paths[1], 'other')
  assert.throws(() => run('apply', '--claude', '--days', '0'), /Plan changed/)
  assert.ok(paths.every(existsSync))
})

test('catalog repair ignores config and protects live, remote, recent and recoverable sessions', (t) => {
  const { home, run } = fixture(t)
  const files = createCodexProfile(home)
  writeFileSync(join(home, 'agents-cleanup.json'), '{"hardcore":true,"apply":true}')
  const db = new DatabaseSync(join(home, 'sqlite', 'codex.db'))
  t.after(() => db.close())
  db.exec(`CREATE TABLE local_thread_catalog(host_id TEXT, thread_id TEXT,
    observation_sequence INTEGER, source_updated_at REAL, missing_candidate INTEGER DEFAULT 0)`)
  const add = db.prepare('INSERT INTO local_thread_catalog VALUES (?, ?, 1, ?, 0)')
  const orphan = ids[0].replace(/^0/, 'a')
  const archived = ids[0].replace(/^0/, 'b')
  const history = ids[0].replace(/^0/, 'c')
  const recent = ids[0].replace(/^0/, 'd')
  for (const id of [...ids, orphan, archived, history]) add.run('local', id, 1)
  add.run('remote', orphan, 1)
  add.run('local', recent, Date.now() / 1000)
  mkdirSync(join(home, 'archived_sessions'))
  writeFileSync(join(home, 'archived_sessions', `rollout-${archived}.jsonl`), '')
  const store = new DatabaseSync(join(home, 'thread_history_1.sqlite'))
  store.exec('CREATE TABLE thread_turns(thread_id TEXT); CREATE TABLE thread_items(thread_id TEXT)')
  store.prepare('INSERT INTO thread_items VALUES (?)').run(history)
  store.close()
  const marked = () =>
    db
      .prepare(
        'SELECT thread_id FROM local_thread_catalog WHERE missing_candidate = 1 ORDER BY thread_id',
      )
      .all()
      .map((row) => row.thread_id)
  assert.throws(() => run('--codex-catalog', '--hardcore'), /only supports/)
  assert.match(run('--codex-catalog'), /mark 1 missing/)
  assert.deepEqual(marked(), [])
  run('--codex-catalog', '--apply')
  assert.deepEqual(marked(), [orphan])
  assert.ok(files.every(existsSync))
  assert.match(run('--codex-catalog'), /0 planned/)
  run('--codex', '--days', '0', '--apply')
  assert.deepEqual(marked(), [ids[0], orphan, recent])
})

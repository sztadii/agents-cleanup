import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../cleanup.mjs', import.meta.url))
const ids = Array.from({ length: 3 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`)

test('both providers use transcript modification times and a seven-day default', (t) => {
  const { codex, project, run } = fixture(t)
  const old = [
    join(codex, 'sessions', '2026', '04', '01', `rollout-2026-04-01T08-00-00-${ids[0]}.jsonl`),
    join(project, `${ids[0]}.jsonl`),
  ]
  const recent = [
    join(codex, 'archived_sessions', '2026', `rollout-${ids[1]}.jsonl`),
    join(project, `${ids[1]}.jsonl`),
  ]
  const fresh = [
    join(codex, 'sessions', `rollout-${ids[2]}.jsonl`),
    join(project, `${ids[2]}.jsonl`),
  ]
  for (const path of old) createFile(path, 8)
  for (const path of recent) createFile(path, 2.5)
  for (const path of fresh) createFile(path, 1.5)
  assert.match(run('check'), /Codex sessions: 1\nClaude Code sessions: 1/)
  assert.match(run('check', '--days', '2'), /Codex sessions: 2\nClaude Code sessions: 2/)
  assert.ok([...old, ...recent].every(existsSync))
  assert.match(run('apply', '--days', '2'), /Codex sessions: 2\nClaude Code sessions: 2/)
  assert.ok(![...old, ...recent].some(existsSync))
  assert.ok(fresh.every(existsSync))
})

test('zero days removes even fresh global sessions without querying processes', (t) => {
  const { home, codex, project, run } = fixture(t)
  const files = [
    join(codex, 'sessions', `rollout-${ids[0]}.jsonl`),
    join(project, `${ids[0]}.jsonl`),
  ]
  for (const path of files) createFile(path)
  writeFileSync(join(home, 'pgrep'), '#!/bin/sh\n> "$HOME/queried"\necho 123\n', { mode: 0o755 })
  mkdirSync(join(home, 'repos'))
  const args = ['--repos-dir', 'repos', '--days', '0']
  assert.match(run(...args), /Codex sessions: 1\nClaude Code sessions: 1/)
  assert.ok(files.every(existsSync))
  assert.match(run(...args, '--apply'), /Codex sessions: 1\nClaude Code sessions: 1/)
  assert.ok(!files.some(existsSync))
  assert.ok(!existsSync(join(home, 'queried')))
})

test('unrelated files and orphaned session data survive zero days', (t) => {
  const { codex, claude, project, run } = fixture(t)
  const keep = [
    join(codex, 'sessions', 'rollout-invalid.jsonl'),
    join(codex, 'sessions', `notes-${ids[0]}.jsonl`),
    join(codex, 'shell_snapshots', `${ids[0]}.sh`),
    join(codex, 'elsewhere', `rollout-${ids[0]}.jsonl`),
    join(project, 'notes.jsonl'),
    join(project, ids[0], 'subagents', `${ids[1]}.jsonl`),
    join(claude, 'debug', `${ids[0]}.txt`),
    join(claude, 'shell-snapshots', 'snapshot-zsh-abcdefghijkl.sh'),
  ]
  for (const path of keep) createFile(path, 8)
  assert.match(run('--days', '0', '--apply'), /Codex sessions: 0\nClaude Code sessions: 0/)
  assert.ok(keep.every(existsSync))
})

test('Claude removes newer related files with an old transcript', (t) => {
  const { claude, project, run } = fixture(t)
  const id = ids[0]
  const transcript = join(project, `${id}.jsonl`)
  const related = [
    join(project, id, 'subagents', 'agent-test.jsonl'),
    join(project, id, 'tool-results', 'output.txt'),
    join(project, id, 'custom-title.json'),
    join(project, `${id}.desktop-released.json`),
    join(claude, 'file-history', id, 'starter.json'),
    join(claude, 'session-env', id, 'starter'),
    join(claude, 'debug', `${id}.txt`),
  ]
  const keep = join(project, id, 'notes.txt')
  createFile(transcript, 8)
  for (const path of [...related, keep]) createFile(path)
  assert.match(run('check'), /Claude Code sessions: 1/)
  assert.ok(related.every(existsSync))
  assert.match(run('apply'), /Claude Code sessions: 1/)
  assert.ok(![transcript, ...related].some(existsSync))
  assert.ok(existsSync(keep))
})

test('Claude refuses linked tool results before removing a transcript', (t) => {
  const { home, project, run } = fixture(t)
  const transcript = join(project, `${ids[0]}.jsonl`)
  createFile(transcript)
  mkdirSync(join(project, ids[0]))
  symlinkSync(home, join(project, ids[0], 'tool-results'))
  assert.throws(() => run('--days', '0', '--apply'), /tool-results/)
  assert.ok(existsSync(transcript))
})

test('a linked Codex rollout blocks deletion across both profiles', (t) => {
  const { codex, project, run } = fixture(t)
  const transcript = join(project, `${ids[0]}.jsonl`)
  const sessions = join(codex, 'sessions')
  createFile(transcript)
  mkdirSync(sessions, { recursive: true })
  const link = join(sessions, `rollout-${ids[1]}.jsonl`)
  symlinkSync(transcript, link)
  assert.throws(() => run('--days', '0', '--apply'), /Unexpected transcript/)
  assert.ok(existsSync(transcript) && existsSync(link))
})

test('Codex removes only the selected files even when CLI deletion would cascade', (t) => {
  const { home, codex, run } = fixture(t)
  const transcript = join(codex, 'sessions', `rollout-${ids[0]}.jsonl`)
  const snapshots = join(codex, 'shell_snapshots')
  const owned = [
    join(snapshots, `${ids[0]}.123.sh`),
    join(codex, 'tui-thread-reference-capabilities', ids[0]),
  ]
  const keep = [join(snapshots, `${ids[1]}.123.sh`), join(snapshots, `${ids[0]}.notes.sh`)]
  createFile(transcript, 8)
  for (const path of [...owned, ...keep, join(codex, 'state_5.sqlite')]) createFile(path)
  const child = join(codex, 'sessions', `rollout-${ids[1]}.jsonl`)
  createFile(child)
  writeFileSync(join(home, 'codex'), '#!/bin/sh\n> "$HOME/called"\nexit 1\n', { mode: 0o755 })
  assert.match(run('check'), /Codex sessions: 1/)
  assert.ok(existsSync(transcript) && owned.every(existsSync))
  assert.match(run('apply'), /Codex sessions: 1/)
  assert.ok(!existsSync(join(home, 'called')))
  assert.ok(!existsSync(transcript) && !owned.some(existsSync))
  assert.ok(existsSync(child) && keep.every(existsSync))
})

test('profiles keep their session indexes and configuration files', (t) => {
  const { codex, claude, project, run } = fixture(t)
  const files = [
    join(codex, 'sessions', `rollout-${ids[0]}.jsonl`),
    join(project, `${ids[0]}.jsonl`),
  ]
  const keep = [
    join(codex, 'state_5.sqlite'),
    join(codex, 'session_index.jsonl'),
    join(codex, 'config.toml'),
    join(project, 'sessions-index.json'),
    join(claude, 'settings.json'),
  ]
  for (const path of [...files, ...keep]) createFile(path)
  assert.match(run('--days', '0', '--apply'), /Codex sessions: 1\nClaude Code sessions: 1/)
  assert.ok(!files.some(existsSync) && keep.every(existsSync))
})

test('an ambiguous Codex session stops cleanup before any deletion', (t) => {
  const { codex, project, run } = fixture(t)
  const paths = [
    join(codex, 'sessions', `rollout-${ids[0]}.jsonl`),
    join(codex, 'archived_sessions', `rollout-${ids[0]}.jsonl`),
    join(project, `${ids[1]}.jsonl`),
  ]
  for (const path of paths) createFile(path)
  assert.throws(() => run('--days', '0', '--apply'), /Ambiguous session/)
  assert.ok(paths.every(existsSync))
})

test('apply rechecks transcript ages without requiring a prior count', (t) => {
  const { codex, project, run } = fixture(t)
  const first = join(codex, 'sessions', `rollout-${ids[0]}.jsonl`)
  const second = join(project, `${ids[1]}.jsonl`)
  for (const path of [first, second]) createFile(path, 8)
  assert.match(run('check'), /Codex sessions: 1\nClaude Code sessions: 1/)
  writeFileSync(second, 'updated')
  assert.match(run('apply'), /Codex sessions: 1\nClaude Code sessions: 0/)
  assert.ok(!existsSync(first) && existsSync(second))
})

function createFile(path, days = 0) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, 'data')
  const now = Date.now() / 1000
  utimesSync(path, now, now - days * 86400)
}

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'session-test-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const codex = join(home, 'codex-profile')
  const claude = join(home, 'claude-profile')
  const project = join(claude, 'projects', 'example')
  const env = { HOME: home, PATH: home, CODEX_HOME: codex, CLAUDE_CONFIG_DIR: claude }
  const run = (...args) =>
    execFileSync(process.execPath, [cli, ...args], {
      cwd: home,
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    })
  return { home, codex, claude, project, run }
}

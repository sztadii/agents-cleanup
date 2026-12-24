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
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { cleanRepositories } from '../src/git.mjs'

const cli = fileURLToPath(new URL('../cleanup.mjs', import.meta.url))

test('help lists the supported arguments', (t) => {
  const { home, run } = fixture(t)
  for (const flag of ['--help', '-h']) {
    const output = run(home, process.execPath, cli, flag)
    assert.match(output, /--repos-dir[\s\S]*--days/)
    assert.doesNotMatch(output, /--soft|--hard|--repo /)
  }
})

test('only command-line arguments control cleanup', (t) => {
  const { home, git, clean, branches } = fixture(t)
  writeFileSync(join(home, 'agents-cleanup.json'), '{"days":0,"apply":true}')
  git('branch', 'fresh')
  assert.match(clean(home), /To remove\nBranches: 0/)
  assert.match(clean(home, '--days', '0'), /To remove\nBranches: 1/)
  assert.deepEqual(branches(), ['fresh', 'trunk'])
})

test('invalid options stop cleanup before scanning', (t) => {
  const { home, run } = fixture(t)
  const execute = (...args) => run(home, process.execPath, cli, ...args)
  for (const flag of ['soft', 'hard', 'repo', 'all-repos', 'stashes', 'force'])
    assert.throws(() => execute(`--${flag}`), /Unknown option/)
  for (const days of ['-1', '0.5', '', 'abc', '100001'])
    assert.throws(() => execute(`--days=${days}`), /Invalid --days/)
  assert.throws(() => execute('--repos-dir', ''), /Expected a repository directory/)
  assert.throws(() => execute('check', '--apply'), /Cannot combine/)
})

test('scan errors stop immediate cleanup before branch deletion', (t) => {
  const { home, git, run, branches, clean } = fixture(t)
  git('branch', 'fresh')
  run(home, 'git', 'clone', 'origin.git', 'workspace/second')
  run(home, 'git', '-C', 'workspace/second', 'remote', 'set-url', 'origin', join(home, 'missing'))
  assert.throws(() => clean(home, '--days', '0', '--apply'), /missing/)
  assert.deepEqual(branches(), ['fresh', 'trunk'])
})

test('only restoring a missing default branch fetches the latest origin tip', (t) => {
  const { home, git, run, clean, branches } = fixture(t)
  const before = git('rev-parse', 'HEAD')
  run(home, 'git', 'clone', 'origin.git', 'other')
  run(home, 'git', '-C', 'other', 'commit', '--allow-empty', '-m', 'Remote change')
  run(home, 'git', '-C', 'other', 'push', 'origin', 'trunk')
  const tip = run(home, 'git', '-C', 'other', 'rev-parse', 'HEAD')

  git('switch', '-c', 'first')
  clean(home, '--days', '0', '--apply')
  assert.deepEqual(branches(), ['trunk'])
  assert.equal(git('rev-parse', 'origin/trunk'), before)

  git('switch', '-c', 'second')
  git('branch', '-D', 'trunk')
  assert.match(clean(home, '--days', '0'), /Branches: 1/)
  assert.deepEqual(branches(), ['second'])
  assert.equal(git('rev-parse', 'origin/trunk'), before)

  assert.match(clean(home, '--days', '0', '--apply'), /Branches: 1/)
  assert.deepEqual(branches(), ['trunk'])
  assert.equal(git('rev-parse', 'HEAD'), tip)
  assert.equal(git('rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/trunk')
})

test('cleanup protects the current remote default even when origin/HEAD is stale', (t) => {
  const { home, git, run, clean, branches } = fixture(t)
  git('branch', 'new-default')
  git('push', 'origin', 'new-default')
  run(home, 'git', '-C', 'origin.git', 'symbolic-ref', 'HEAD', 'refs/heads/new-default')
  assert.equal(git('symbolic-ref', 'refs/remotes/origin/HEAD'), 'refs/remotes/origin/trunk')

  clean(home, '--days', '0', '--apply')
  assert.deepEqual(branches(), ['new-default'])
  assert.equal(git('branch', '--show-current'), 'new-default')
})

test('edits after the scan stop worktree removal', async (t) => {
  const { home, tree, git } = fixture(t)
  git('worktree', 'add', '-b', 'linked', tree)
  const file = join(tree, 'file')
  writeFileSync(file, 'first')
  const actions = new Map()
  await cleanRepositories([join(home, 'workspace')], {
    days: 0,
    old: () => true,
    add: (kind, remove) => actions.set(kind, remove),
  })

  writeFileSync(file, 'updated')
  assert.throws(actions.get('worktrees'), /Changed/)
  assert.ok(existsSync(file))
})

test('zero includes checked-out, unmerged and dirty work, leaving the default branch and stashes', (t) => {
  const { home, repo, tree, git, clean, branches } = fixture(t)
  git('worktree', 'add', '-b', 'linked', tree)
  git('switch', '-c', 'topic')
  git('commit', '--allow-empty', '-m', 'Unmerged')
  writeFileSync(join(repo, 'file'), 'saved')
  git('stash', 'push')
  const file = join(tree, 'unsaved')
  writeFileSync(file, 'local')
  const fd = openSync(file, 'r')
  try {
    assert.match(clean(home, '--days', '0'), /Branches: 2\nWorktrees: 1/)
    assert.ok(existsSync(tree))
    assert.deepEqual(branches(), ['linked', 'topic', 'trunk'])
    assert.match(clean(home, 'apply', '--days', '0'), /Branches: 2\nWorktrees: 1/)
    assert.ok(!existsSync(tree))
    assert.deepEqual(branches(), ['trunk'])
    assert.equal(git('branch', '--show-current'), 'trunk')
    assert.ok(git('stash', 'list'))
  } finally {
    closeSync(fd)
  }
})

test('zero removes the current linked worktree even if locked', (t) => {
  const { tree, git, clean, branches } = fixture(t)
  git('worktree', 'add', '-b', 'linked', tree)
  git('worktree', 'lock', tree)
  assert.match(clean(tree, '--days', '0'), /Worktrees: 1/)
  assert.match(clean(tree, 'apply', '--days', '0'), /Branches: 1\nWorktrees: 1/)
  assert.ok(!existsSync(tree))
  assert.deepEqual(branches(), ['trunk'])
})

test('primary edits survive zero days on both the default branch and a topic', (t) => {
  const { home, repo, git, clean, branches } = fixture(t)
  writeFileSync(join(repo, 'file'), 'local')
  assert.match(clean(home, '--days', '0', '--apply'), /Branches: 0/)
  assert.match(git('status', '--porcelain'), /M file/)
  git('switch', '-c', 'topic')
  assert.match(clean(repo, '--days', '0', '--apply'), /Branches: 1/)
  assert.deepEqual(
    branches().filter((name) => !name.startsWith('(')),
    ['trunk'],
  )
  assert.equal(git('branch', '--show-current'), '')
  assert.match(git('status', '--porcelain'), /M file/)
})

test('branch age includes creation and recent switches even when the commit is old', (t) => {
  const { home, git, ago, clean, branches } = fixture(t)
  ago(8, 'commit', '--allow-empty', '-m', 'Old')
  ago(8, 'branch', 'stale')
  ago(3, 'branch', 'three')
  ago(1, 'branch', 'one')
  ago(8, 'branch', 'visited')
  git('branch', 'fresh')
  git('switch', 'visited')
  git('switch', 'trunk')
  assert.match(clean(home), /Branches: 1/)
  assert.match(clean(home, '--days', '2', '--apply'), /Branches: 2\nWorktrees: 0/)
  assert.deepEqual(branches(), ['fresh', 'one', 'trunk', 'visited'])
})

test('recent HEAD activity protects the primary checkout and its branch', (t) => {
  const { home, git, ago, clean } = fixture(t)
  ago(5, 'branch', 'old')
  git('switch', 'old')
  assert.match(clean(home, '--days', '2', '--apply'), /Branches: 0/)
  assert.equal(git('branch', '--show-current'), 'old')
})

test('an old checked-out branch is removed only after its files age out', (t) => {
  const { home, repo, git, ago, clean } = fixture(t)
  ago(5, 'switch', '-c', 'old')
  const file = join(repo, 'file')
  writeFileSync(file, 'edit')
  assert.match(clean(home, '--days', '2', '--apply'), /Branches: 0/)
  assert.equal(git('branch', '--show-current'), 'old')
  utimesSync(file, 1, 1)
  assert.match(clean(home, '--days', '2', '--apply'), /Branches: 1\nWorktrees: 0/)
  assert.equal(git('branch', '--show-current'), '')
})

test('worktree age includes HEAD and modified, deleted, ignored and untracked files', (t) => {
  const { home, repo, git, ago, clean, branches } = fixture(t)
  writeFileSync(join(repo, '.gitignore'), 'cache\n')
  git('add', '.gitignore')
  git('commit', '-m', 'Ignore cache')
  const paths = ['old', 'young', 'changed', 'deleted', 'untracked', 'ignored']
  for (const name of paths)
    ago(name === 'young' ? 1 : 3, 'worktree', 'add', '-b', name, join(home, name))
  writeFileSync(join(home, 'old', 'file'), 'old changes')
  utimesSync(join(home, 'old', 'file'), 1, 1)
  writeFileSync(join(home, 'changed', 'file'), 'new edit')
  rmSync(join(home, 'deleted', 'file'))
  writeFileSync(join(home, 'untracked', 'local'), 'new')
  writeFileSync(join(home, 'ignored', 'cache'), 'new')
  assert.match(clean(home, '--days', '2', '--apply'), /Branches: 1\nWorktrees: 1/)
  assert.ok(!existsSync(join(home, 'old')))
  for (const name of paths.slice(1)) {
    assert.ok(existsSync(join(home, name)), name)
    assert.ok(branches().includes(name), name)
  }
})

test('repositories without origin keep the primary branch and clean local branches', (t) => {
  const { home, git, clean, branches } = fixture(t)
  git('remote', 'remove', 'origin')
  git('branch', 'extra')
  assert.match(clean(home, '--days', '0', '--apply'), /Branches: 1/)
  assert.deepEqual(branches(), ['trunk'])
})

test('default output contains only counts, and apply uses a fresh scan without a cache', (t) => {
  const { home, git, run, tree } = fixture(t)
  const execute = (...args) => run(join(home, 'workspace'), process.execPath, cli, ...args)
  assert.equal(
    execute(),
    'To remove\nBranches: 0\nWorktrees: 0\nCodex sessions: 0\nClaude Code sessions: 0',
  )
  git('worktree', 'add', '-b', 'linked', tree)
  for (const dir of ['.codex/sessions', '.claude/projects/example']) {
    mkdirSync(join(home, dir), { recursive: true })
    const prefix = dir.startsWith('.codex') ? 'rollout-' : ''
    writeFileSync(join(home, dir, `${prefix}00000000-0000-4000-8000-000000000001.jsonl`), '')
  }
  assert.equal(
    execute('check', '--days', '0'),
    'To remove\nBranches: 1\nWorktrees: 1\nCodex sessions: 1\nClaude Code sessions: 1',
  )
  git('branch', 'extra')
  assert.equal(
    execute('apply', '--days', '0'),
    'Removed\nBranches: 2\nWorktrees: 1\nCodex sessions: 1\nClaude Code sessions: 1',
  )
  assert.ok(!existsSync(join(home, '.cache', 'agents-cleanup')))
  assert.match(execute('apply', '--days', '0'), /Branches: 0\nWorktrees: 0/)
})

test('repos-dir selects direct repositories and includes their external worktrees', (t) => {
  const { home, git, run, branches, tree } = fixture(t)
  git('worktree', 'add', '--detach', tree)
  git('branch', 'merged')
  for (const path of ['company-xyz/project', 'workspace/.oh-my-zsh', 'workspace/nested/project']) {
    run(home, 'git', 'clone', 'origin.git', path)
    run(join(home, path), 'git', 'branch', 'merged')
  }
  const cleanup = (...args) =>
    run(
      home,
      process.execPath,
      cli,
      '--days',
      '0',
      '--repos-dir',
      'workspace',
      '--repos-dir',
      join(home, 'company-xyz'),
      ...args,
    )
  const output = cleanup('--repos-dir', './workspace')
  assert.match(output, /Branches: 2\nWorktrees: 1/)
  assert.ok(existsSync(tree))
  assert.throws(() => cleanup('--all-repos'), /Unknown option/)
  assert.throws(() => cleanup('--repo', 'workspace/.oh-my-zsh'))
  assert.match(cleanup('--apply'), /Branches: 2\nWorktrees: 1/)
  assert.ok(!existsSync(tree))
  assert.deepEqual(branches(), ['trunk'])
  for (const path of ['workspace/.oh-my-zsh', 'workspace/nested/project'])
    assert.match(run(join(home, path), 'git', 'branch'), /merged/)
})

test('origin checks overlap', (t) => {
  const { home, run } = fixture(t)
  run(home, 'git', 'clone', 'origin.git', 'workspace/second')
  const git = run(home, 'which', 'git')
  writeFileSync(
    join(home, 'git'),
    `#!/bin/sh
if [ "$1" = ls-remote ]; then
  case "$PWD" in
    */second) touch "$HOME/started" ;;
    *)
      i=0
      while [ ! -f "$HOME/started" ]; do
        i=$((i+1))
        [ "$i" -lt 100 ] || exit 1
        sleep 0.02
      done ;;
  esac
fi
exec "${git}" "$@"
`,
    { mode: 0o755 },
  )
  const output = run(
    home,
    'env',
    `PATH=${home}:${process.env.PATH}`,
    process.execPath,
    cli,
    '--repos-dir',
    'workspace',
  )
  assert.match(output, /Branches: 0/)
  assert.ok(existsSync(join(home, 'started')))
})

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-test-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  for (const tool of ['pgrep', 'lsof'])
    writeFileSync(join(home, tool), '#!/bin/sh\nexit 2\n', { mode: 0o755 })
  const repo = join(home, 'workspace', 'example repo')
  const tree = join(home, 'linked tree')
  const origin = join(home, 'origin.git')
  const env = {
    HOME: home,
    PATH: `${home}:${process.env.PATH}`,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  }
  const run = (cwd, cmd, ...args) =>
    execFileSync(cmd, args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  const git = (...args) => run(repo, 'git', ...args)
  const ago = (days, ...args) =>
    run(
      repo,
      'env',
      `GIT_COMMITTER_DATE=${new Date(Date.now() - days * 86400000).toISOString()}`,
      'git',
      ...args,
    )
  const clean = (cwd, ...args) =>
    run(cwd, process.execPath, cli, ...args, '--repos-dir', join(home, 'workspace'))
  const branches = () => git('branch', '--format=%(refname:short)').split('\n')

  run(home, 'git', 'init', '-b', 'trunk', repo)
  writeFileSync(join(repo, 'file'), 'initial')
  git('add', 'file')
  git('commit', '-m', 'Initial')
  git('clone', '--bare', repo, origin)
  git('remote', 'add', 'origin', origin)
  git('fetch', 'origin')
  git('remote', 'set-head', 'origin', '-a')
  return { home, repo, tree, git, ago, clean, branches, run }
}

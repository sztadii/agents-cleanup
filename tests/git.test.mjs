import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../cleanup.mjs', import.meta.url))

test('no arguments without configuration and help flags show usage', (t) => {
  const { home, run } = fixture(t)
  const output = run(home, process.execPath, cli)
  assert.match(output, /Preview by default/)
  assert.match(output, /Actions[\s\S]*Repositories[\s\S]*Options[\s\S]*--soft[\s\S]*--hardcore\b/)
  assert.doesNotMatch(output, /planned|completed/)
  assert.ok(!output.includes('\x1b'))
  writeFileSync(join(home, 'agents-cleanup.json'), '{')
  for (const flag of ['--help', '-h']) assert.equal(run(home, process.execPath, cli, flag), output)
  assert.throws(() => run(home, process.execPath, cli, '--hard'), /Unknown option/)
})

test('configured actions default to preview and support explicit and configured apply', (t) => {
  const { home, git, run, branches } = fixture(t)
  const execute = (...args) => run(home, process.execPath, cli, ...args)
  const file = join(home, 'agents-cleanup.json')
  const config = { branches: true, 'repos-dir': ['~/workspace'], days: 0 }
  writeFileSync(file, JSON.stringify(config))
  git('branch', 'merged')
  assert.match(execute(), /1 planned/)
  assert.match(execute('apply'), /1 completed/)
  assert.deepEqual(branches(), ['trunk'])
  writeFileSync(file, JSON.stringify({ ...config, apply: true }))
  git('branch', 'another')
  assert.match(execute(), /1 completed/)
  assert.deepEqual(branches(), ['trunk'])
  git('branch', 'before-check')
  assert.throws(() => execute('check', '--apply'), /Cannot combine/)
  assert.match(execute('check'), /1 planned/)
  assert.deepEqual(branches(), ['before-check', 'trunk'])
  git('branch', 'after-check')
  assert.match(execute(), /2 completed/)
  assert.deepEqual(branches(), ['trunk'])
})

test('soft with configured apply runs immediately but still aborts on scan errors', (t) => {
  const { home, repo, git, run, branches } = fixture(t)
  const execute = () => run(home, process.execPath, cli, '--soft')
  const file = join(home, 'agents-cleanup.json')
  git('branch', 'merged')
  writeFileSync(file, JSON.stringify({ repo: [repo, join(home, 'missing')], days: 0, apply: true }))
  assert.throws(execute, /Scan failed/)
  assert.deepEqual(branches(), ['merged', 'trunk'])
  writeFileSync(file, JSON.stringify({ repo, days: 0, apply: true }))
  assert.match(execute(), /1 completed/)
  assert.deepEqual(branches(), ['trunk'])
})

test('CLI selectors and days replace configured defaults', (t) => {
  const { home, git, clean } = fixture(t)
  git('branch', 'merged')
  writeFileSync(
    join(home, 'agents-cleanup.json'),
    JSON.stringify({
      branches: true,
      'repos-dir': join(home, 'missing'),
      days: 30,
    }),
  )
  assert.match(clean(home), /1 planned/)
  assert.match(clean(home, '--apply'), /1 completed/)
})

test('home shortcuts and absolute paths produce the same plan', (t) => {
  const { home, repo, run } = fixture(t)
  const file = join(home, 'agents-cleanup.json')
  for (const [key, shortcut, absolute] of [
    ['repo', '~/workspace/example repo', repo],
    ['repos-dir', '~', home],
  ]) {
    writeFileSync(file, JSON.stringify({ [key]: shortcut, branches: true }))
    assert.match(run(home, process.execPath, cli), /0 planned/)
    writeFileSync(file, JSON.stringify({ [key]: absolute, branches: true }))
    assert.match(run(home, process.execPath, cli, 'apply'), /0 completed/)
  }
})

test('configuration rejects relative paths for every repository selector', (t) => {
  const { home, repo, run } = fixture(t)
  for (const config of [{ repo: '../repo' }, { 'repos-dir': [home, 'workspace'] }]) {
    writeFileSync(join(home, 'agents-cleanup.json'), JSON.stringify(config))
    assert.throws(() => run(home, process.execPath, cli, '--branches'), /expected absolute paths/)
  }
  writeFileSync(join(home, 'agents-cleanup.json'), JSON.stringify({ repo, branches: true }))
  assert.match(run(home, process.execPath, cli), /0 planned/)
})

test('invalid configuration stops cleanup before scanning', (t) => {
  const { home, run } = fixture(t)
  for (const input of [
    '{',
    'null',
    '[]',
    '{"typo":true}',
    '{"apply":"false"}',
    '{"repo":[]}',
    '{"days":false}',
  ]) {
    writeFileSync(join(home, 'agents-cleanup.json'), input)
    assert.throws(() => run(home, process.execPath, cli, '--branches'), /agents-cleanup.json/)
  }
})

test('Git actions outside a repository explain how to select one', (t) => {
  const { home, run } = fixture(t)
  for (const args of [[], ['--repo', home], ['--claude', '--apply']]) {
    assert.throws(
      () => run(home, process.execPath, cli, '--worktrees', ...args),
      (error) => {
        assert.match(error.stderr, /Not inside a Git repository/)
        assert.match(error.stderr, /--repo PATH.*--repos-dir PATH/)
        assert.doesNotMatch(error.stderr, /fatal:|git worktree list/)
        assert.doesNotMatch(error.stdout, /Claude Code/)
        return true
      },
    )
  }
})

test('preview leaves all selected resources intact even with --force', (t) => {
  const { home, repo, tree, git, clean, branches } = fixture(t)
  git('worktree', 'add', '-b', 'linked', tree)
  git('branch', 'merged')
  git('switch', '-c', 'topic')
  writeFileSync(join(repo, 'file'), 'saved')
  git('stash', 'push')
  clean(home, '--branches', '--worktrees', '--checkout', '--stashes', '--force')
  assert.equal(git('branch', '--show-current'), 'topic')
  assert.deepEqual(branches(), ['linked', 'merged', 'topic', 'trunk'])
  assert.ok(existsSync(tree))
  assert.ok(git('stash', 'list'))
})

test('preview and apply both refresh a stale origin before selecting branches', (t) => {
  const { home, git, run, clean, branches } = fixture(t)
  git('branch', 'merged')
  const before = git('rev-parse', 'HEAD')
  run(home, 'git', 'clone', 'origin.git', 'other')
  run(home, 'git', '-C', 'other', 'commit', '--allow-empty', '-m', 'Remote change')
  run(home, 'git', '-C', 'other', 'push', 'origin', 'trunk')
  const tip = run(home, 'git', '-C', 'other', 'rev-parse', 'HEAD')
  assert.equal(git('rev-parse', 'origin/trunk'), before)
  assert.match(clean(home, '--branches'), /delete branch merged /)
  assert.equal(git('rev-parse', 'origin/trunk'), tip)
  assert.equal(git('rev-parse', 'HEAD'), before)
  assert.deepEqual(branches(), ['merged', 'trunk'])
  git('update-ref', 'refs/remotes/origin/trunk', before)
  assert.match(clean(home, '--branches', '--apply'), /delete branch merged /)
  assert.equal(git('rev-parse', 'origin/trunk'), tip)
  assert.deepEqual(branches(), ['trunk'])
})

test('branch cleanup keeps unmerged work and checked-out branches', (t) => {
  const { home, tree, git, clean, branches } = fixture(t)
  git('worktree', 'add', '-b', 'linked', tree)
  git('branch', 'merged')
  git('switch', '-c', 'unique')
  git('commit', '--allow-empty', '-m', 'Unmerged')
  git('switch', 'trunk')
  clean(home, '--branches')
  clean(home, '--branches', '--apply')
  assert.deepEqual(branches(), ['linked', 'trunk', 'unique'])
  clean(home, '--branches', '--force')
  clean(home, '--branches', '--apply', '--force')
  assert.deepEqual(branches(), ['linked', 'trunk'])
  assert.ok(existsSync(tree))
})

test('worktree cleanup protects the current tree and requires force for dirty files', (t) => {
  const { home, tree, git, clean, branches } = fixture(t)
  git('worktree', 'add', '-b', 'linked', tree)
  git('-C', tree, 'commit', '--allow-empty', '-m', 'Unmerged')
  const file = join(tree, 'unsaved')
  writeFileSync(file, 'keep')
  clean(home, '--worktrees')
  clean(home, '--worktrees', '--apply')
  assert.ok(existsSync(file))
  clean(tree, '--worktrees', '--force')
  clean(tree, '--worktrees', '--apply', '--force')
  assert.ok(existsSync(file))
  assert.deepEqual(branches(), ['linked', 'trunk'])
  clean(home, '--worktrees', '--force')
  clean(home, '--worktrees', '--apply', '--force')
  assert.ok(!existsSync(tree))
  assert.deepEqual(branches(), ['trunk'])
})

test('worktree cleanup selects only branches from removed worktrees and respects merge status', (t) => {
  const { home, tree, git, clean, branches } = fixture(t)
  git('branch', 'unrelated')
  git('worktree', 'add', '-b', 'linked', tree)
  const other = join(home, 'other')
  git('worktree', 'add', '-b', 'unique', other)
  git('-C', other, 'commit', '--allow-empty', '-m', 'Unmerged')
  const preview = clean(home, '--worktrees')
  assert.match(preview, /delete branch linked /)
  assert.doesNotMatch(preview, /delete branch (unrelated|unique) /)
  assert.ok(existsSync(tree) && existsSync(other))
  assert.match(clean(home, '--worktrees', '--apply'), /3 completed/)
  assert.ok(!existsSync(tree) && !existsSync(other))
  assert.deepEqual(branches(), ['trunk', 'unique', 'unrelated'])
})

test('checkout uses the remote default and stash cleanup is independent', (t) => {
  const { home, repo, git, clean, branches } = fixture(t)
  git('switch', '-c', 'topic')
  writeFileSync(join(repo, 'file'), 'saved')
  git('stash', 'push')
  clean(home, '--checkout')
  clean(home, '--checkout', '--apply')
  assert.equal(git('branch', '--show-current'), 'trunk')
  assert.ok(git('stash', 'list'))
  clean(home, '--stashes')
  clean(home, '--stashes', '--apply')
  assert.equal(git('stash', 'list'), '')
  assert.deepEqual(branches(), ['topic', 'trunk'])
})

test('default age protects new branches, including those pointing at older commits', (t) => {
  const { home, repo, git, branches, run } = fixture(t)
  git('branch', 'fresh')
  const args = [cli, '--repo', repo, '--branches']
  run(home, process.execPath, ...args)
  run(home, process.execPath, ...args, '--apply')
  assert.ok(branches().includes('fresh'))
})

test('explicit checkout in the current repo keeps the starting branch', (t) => {
  const { repo, git, branches, clean } = fixture(t)
  git('switch', '-c', 'topic')
  clean(repo, '--checkout', '--branches')
  clean(repo, '--checkout', '--branches', '--apply')
  assert.equal(git('branch', '--show-current'), 'trunk')
  assert.ok(branches().includes('topic'))
})

test('rejects the removed --reset flag even with --force', (t) => {
  const { home, clean } = fixture(t)
  assert.throws(() => clean(home, '--reset', '--force', '--apply'), /Unknown option.*--reset/)
})

test('soft removes clean worktrees and merged branches without forcing cleanup', (t) => {
  const { home, repo, tree, git, clean, branches, run } = fixture(t)
  git('worktree', 'add', '-b', 'linked', tree)
  git('branch', 'merged')
  git('switch', '-c', 'unique')
  git('commit', '--allow-empty', '-m', 'Unmerged')
  git('switch', '-c', 'current')
  writeFileSync(join(repo, 'file'), 'saved')
  git('stash', 'push')
  assert.match(run(home, process.execPath, cli, '--repo', repo, '--soft'), /0 planned/)
  for (const flag of ['--hardcore', '--force'])
    assert.throws(() => clean(home, '--soft', flag), /cannot be combined/)
  const dirty = join(tree, 'unsaved')
  writeFileSync(dirty, 'keep')
  assert.match(clean(home, '--soft'), /1 planned/)
  rmSync(dirty)
  assert.match(clean(home, '--soft'), /3 planned/)
  clean(home, '--soft', '--apply')
  assert.ok(!existsSync(tree))
  assert.deepEqual(branches(), ['current', 'trunk', 'unique'])
  assert.equal(git('branch', '--show-current'), 'current')
  assert.ok(git('stash', 'list'))
})

test('hardcore discards default branch edits without moving local HEAD', (t) => {
  const { home, repo, git, clean } = fixture(t)
  git('commit', '--allow-empty', '-m', 'Local only')
  const head = git('rev-parse', 'HEAD')
  for (const name of ['file', 'staged', 'new', 'ignored']) writeFileSync(join(repo, name), 'edit')
  writeFileSync(join(repo, '.gitignore'), 'ignored\n')
  git('add', 'staged', 'file')
  writeFileSync(join(repo, 'file'), 'unstaged')
  const before = git('status', '--porcelain')
  const preview = clean(home, '--hardcore')
  assert.match(preview, /discard uncommitted changes on trunk/)
  assert.match(preview, /restore HEAD · MM file/)
  assert.match(preview, /delete · A {2}staged/)
  assert.match(preview, /delete · \?\? new/)
  assert.doesNotMatch(preview, /ignored/)
  clean(home, '--checkout', '--force')
  clean(home, '--checkout', '--force', '--apply')
  clean(repo, '--hardcore')
  clean(repo, '--hardcore', '--apply')
  assert.equal(git('status', '--porcelain'), before)
  clean(home, '--hardcore')
  clean(home, '--hardcore', '--apply')
  assert.equal(git('branch', '--show-current'), 'trunk')
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.ok(existsSync(join(repo, 'ignored')))
  assert.equal(git('status', '--porcelain'), '?? ignored')
})

test('hardcore preserves a dirty primary checkout on another branch', (t) => {
  const { home, repo, git, clean } = fixture(t)
  git('switch', '-c', 'topic')
  writeFileSync(join(repo, 'file'), 'edit')
  clean(home, '--hardcore')
  clean(home, '--hardcore', '--apply')
  assert.equal(git('branch', '--show-current'), 'topic')
  assert.match(git('status', '--porcelain'), /M file/)
})

test('hardcore previews before forcing Git cleanup across projects', (t) => {
  const { home, repo, tree, git, branches, run } = fixture(t)
  git('worktree', 'add', '-b', 'linked', tree)
  writeFileSync(join(tree, 'unsaved'), 'local')
  git('switch', '-c', 'topic')
  git('commit', '--allow-empty', '-m', 'Unmerged')

  writeFileSync(join(repo, 'file'), 'saved')
  git('stash', 'push')
  const hardcore = (...args) =>
    run(join(home, 'workspace'), process.execPath, cli, '--hardcore', ...args)
  assert.match(run(home, process.execPath, cli, '--hardcore'), /0 planned/)
  const preview = hardcore()
  assert.match(preview, /5 planned/)
  assert.match(preview, /remove worktree .*linked tree .*linked @ .*discards local/)
  assert.match(preview, /switch from topic to trunk/)
  assert.match(preview, /delete branch topic .*UNMERGED/)
  assert.match(preview, /delete branch linked .*merged/)
  assert.match(preview, /drop stash@\{0\} .*topic/)
  assert.ok(git('stash', 'list'))
  assert.doesNotMatch(hardcore('--repo', repo), /Codex|Claude/)
  assert.ok(existsSync(tree))
  assert.equal(git('branch', '--show-current'), 'topic')
  hardcore()
  hardcore('--apply')
  assert.equal(git('stash', 'list'), '')
  assert.ok(!existsSync(tree))
  assert.deepEqual(branches(), ['trunk'])
  const empty = hardcore('--repo', repo)
  assert.ok(empty.includes(`${repo}\n  No changes\n`))
  assert.doesNotMatch(empty, /Worktrees|Checkout|Local branches|Stashes/)
})

test('directory scans distinguish empty directories from repositories with no changes', (t) => {
  const { home, repo, run } = fixture(t)
  const empty = run(home, process.execPath, cli, '--repos-dir', '.', '--worktrees')
  assert.ok(empty.includes(`No repositories found directly under ${home}`))
  const workspace = join(home, 'workspace')
  for (const output of [
    run(workspace, process.execPath, cli, '--repos-dir', '.', '--worktrees'),
    run(home, process.execPath, cli, '--repos-dir', workspace, '--branches'),
    run(home, process.execPath, cli, '--repos-dir', workspace, '--branches', '--apply'),
  ]) {
    assert.ok(output.includes(`Scanning 1 repository under ${workspace}`))
    assert.ok(output.includes(`${repo}\n  No changes\n`))
  }
})

test('repos-dir selects direct repositories and includes their external worktrees', (t) => {
  const { home, git, run, branches, tree } = fixture(t)
  git('worktree', 'add', '--detach', tree)
  git('branch', 'merged')
  for (const path of ['company-xyz/project', '.oh-my-zsh', 'workspace/nested/project']) {
    run(home, 'git', 'clone', 'origin.git', path)
    run(join(home, path), 'git', 'branch', 'merged')
  }
  const cleanup = (...args) =>
    run(
      home,
      process.execPath,
      cli,
      '--hardcore',
      '--repos-dir',
      'workspace',
      '--repos-dir',
      join(home, 'company-xyz'),
      ...args,
    )
  const output = cleanup('--repos-dir', './workspace')
  assert.match(output, /3 planned/)
  assert.ok(output.includes(tree) && existsSync(tree))
  assert.doesNotMatch(output, /oh-my-zsh|nested/)
  assert.throws(() => cleanup('--all-repos'), /Unknown option/)
  assert.throws(() => cleanup('--repo', '.oh-my-zsh'))
  cleanup()
  assert.match(cleanup('--apply'), /3 completed/)
  assert.ok(!existsSync(tree))
  assert.deepEqual(branches(), ['trunk'])
  for (const path of ['.oh-my-zsh', 'workspace/nested/project'])
    assert.match(run(join(home, path), 'git', 'branch'), /merged/)
})

test('automatic scans skip hidden repositories unless explicitly selected', (t) => {
  const { home, run } = fixture(t)
  const hidden = join(home, '.oh-my-zsh')
  run(home, 'git', 'clone', 'origin.git', hidden)
  run(hidden, 'git', 'branch', 'merged')
  const cleanup = (...args) => run(home, process.execPath, cli, ...args)
  assert.doesNotMatch(cleanup('--hardcore'), /oh-my-zsh/)
  assert.doesNotMatch(cleanup('--repos-dir', '.', '--branches'), /oh-my-zsh/)
  assert.doesNotMatch(cleanup('--repos-dir', '.', '--hardcore'), /oh-my-zsh/)
  assert.doesNotMatch(cleanup('--repos-dir', '.', '--hardcore', '--apply'), /oh-my-zsh/)
  assert.match(cleanup('--repo', hidden, '--hardcore'), /delete branch merged/)
})

test('origin checks overlap and results stay in selection order', (t) => {
  const { home, repo, run } = fixture(t)
  run(home, 'git', 'clone', 'origin.git', 'second')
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
    '--repo',
    repo,
    '--repo',
    'second',
    '--branches',
  )
  assert.match(output, /example repo[\s\S]*\/second/)
})

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-test-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const repo = join(home, 'workspace', 'example repo')
  const tree = join(home, 'linked tree')
  const origin = join(home, 'origin.git')
  const env = {
    HOME: home,
    PATH: process.env.PATH,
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
  const clean = (cwd, ...args) =>
    run(cwd, process.execPath, cli, ...args, '--repo', repo, '--days', '0')
  const branches = () => git('branch', '--format=%(refname:short)').split('\n')

  run(home, 'git', 'init', '-b', 'trunk', repo)
  writeFileSync(join(repo, 'file'), 'initial')
  git('add', 'file')
  git('commit', '-m', 'Initial')
  git('clone', '--bare', repo, origin)
  git('remote', 'add', 'origin', origin)
  git('fetch', 'origin')
  git('remote', 'set-head', 'origin', '-a')
  return { home, repo, tree, git, clean, branches, run }
}

test('open file descriptors protect linked and primary checkouts even in hardcore', (t) => {
  const { home, repo, tree, git, clean, branches } = fixture(t)
  git('worktree', 'add', '-b', 'linked', tree)
  const files = [tree, repo].map((dir) => join(dir, 'file'))
  const handles = files.map((path) => {
    writeFileSync(path, 'unsaved')
    return openSync(path, 'r')
  })
  try {
    assert.match(clean(home, '--hardcore'), /0 planned/)
    assert.match(clean(home, '--hardcore', '--apply'), /0 completed/)
    assert.ok(files.every(existsSync))
    assert.deepEqual(branches(), ['linked', 'trunk'])
    assert.match(git('status', '--porcelain'), /M file/)
  } finally {
    for (const fd of handles) closeSync(fd)
  }
  assert.match(clean(home, '--hardcore'), /3 planned/)
})

test('--apply runs hardcore without a preview and uses the current scan', (t) => {
  const { home, git, clean, branches } = fixture(t)
  git('branch', 'first')
  assert.match(clean(home, '--hardcore', '--apply'), /1 completed/)
  assert.match(clean(home, '--hardcore'), /0 planned/)
  git('branch', 'second')
  assert.match(clean(home, '--hardcore', '--apply'), /1 completed/)
  assert.deepEqual(branches(), ['trunk'])
})

test('apply requires a matching single-use preview before any branch deletion', (t) => {
  const { home, git, clean, branches } = fixture(t)
  git('branch', 'a')
  assert.throws(() => clean(home, 'apply', '--branches'), /Missing preview/)
  clean(home, '--branches')
  git('branch', 'b')
  assert.throws(() => clean(home, 'apply', '--branches'), /Plan changed/)
  assert.deepEqual(branches(), ['a', 'b', 'trunk'])
  clean(home, '--branches')
  assert.throws(() => clean(home, 'apply', '--branches', '--force'), /Plan changed/)
  clean(home, '--branches')
  clean(home, 'apply', '--branches')
  assert.throws(() => clean(home, 'apply', '--branches'), /Missing preview/)
})

test('same-status edits invalidate the whole preview including earlier worktrees', (t) => {
  const { home, repo, tree, git, clean } = fixture(t)
  git('worktree', 'add', '-b', 'linked', tree)
  for (const dir of [repo, tree]) {
    const file = join(dir, 'file')
    writeFileSync(file, 'before')
    clean(home, '--hardcore')
    writeFileSync(file, 'after!')
    assert.throws(() => clean(home, 'apply', '--hardcore'), /Plan changed/)
    assert.ok(existsSync(tree))
    assert.match(git('status', '--porcelain'), /M file/)
  }
})

test('opening a worktree file after preview stops cleanup before deleting other trees', (t) => {
  const { home, tree, git, clean, branches } = fixture(t)
  const other = join(home, 'other')
  git('worktree', 'add', '-b', 'linked', tree)
  git('worktree', 'add', '-b', 'other', other)
  assert.match(clean(home, '--worktrees'), /4 planned/)
  const fd = openSync(join(other, 'file'), 'r')
  try {
    assert.throws(() => clean(home, 'apply', '--worktrees'), /Plan changed/)
    assert.ok(existsSync(tree) && existsSync(other))
    assert.deepEqual(branches(), ['linked', 'other', 'trunk'])
  } finally {
    closeSync(fd)
  }
})

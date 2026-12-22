import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const execAsync = promisify(execFile)
const concurrency = 4

export async function cleanRepositories(context) {
  const paths = repositoryPaths(context)
  for (let i = 0; i < paths.length; i += concurrency) {
    const batch = paths.slice(i, i + concurrency)
    const results = await Promise.allSettled(batch.map(checkOrigin))
    for (const [index, result] of results.entries())
      context.group(batch[index], () => {
        if (result.status === 'rejected') throw result.reason
        cleanRepository(batch[index], result.value, context)
      })
  }
}

function repositoryPaths(context) {
  const { opt, attempt } = context
  const roots = new Set()
  const visit = (path) => attempt(() => roots.add(repositoryRoot(path)))
  if (opt['repos-dir']) {
    for (const dir of new Set(opt['repos-dir'].map((path) => resolve(path)))) {
      const repositories = scanDirectory(dir)
      const count = repositories.length
      context.report(
        count
          ? `Scanning ${count} ${count === 1 ? 'repository' : 'repositories'} under ${dir}`
          : `No repositories found directly under ${dir}`,
      )
      repositories.forEach(visit)
    }
  } else if (opt.repo) opt.repo.forEach(visit)
  else roots.add(repositoryRoot(process.cwd()))
  return [...roots]
}

function repositoryRoot(path) {
  try {
    const primary = trees(gitAt(path))[0]
    if (!primary || primary.bare) throw Error(`Expected a non-bare repository at ${path}`)
    return realpathSync(primary.worktree)
  } catch (error) {
    if (!error.stderr?.includes('fatal: not a git repository')) throw error
    throw Error(
      `Not inside a Git repository: ${path}\nRun inside a repository or use --repo PATH or --repos-dir PATH.`,
    )
  }
}

function scanDirectory(dir) {
  const repositories = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (
      entry.isDirectory() &&
      lstatSync(join(path, '.git'), { throwIfNoEntry: false })?.isDirectory()
    )
      repositories.push(path)
  }
  return repositories
}

async function checkOrigin(root) {
  const run = (...args) => execAsync('git', args, gitOptions(root))
  const { stdout: remote } = await run('ls-remote', '--symref', 'origin', 'HEAD')
  const base = remote.match(/^ref: refs\/heads\/(.+)\tHEAD$/m)?.[1]
  const tip = remote.match(/^([0-9a-f]+)\tHEAD$/m)?.[1]
  if (!base || !tip) throw Error('Unknown origin HEAD')
  await run(
    'fetch',
    '--no-tags',
    '--no-recurse-submodules',
    '--no-write-fetch-head',
    'origin',
    `refs/heads/${base}:refs/remotes/origin/${base}`,
  )
  return { base, tip }
}

function cleanRepository(root, origin, context) {
  const { opt } = context
  const repo = inspectRepository(root, origin)
  if (opt.worktrees) context.section('Worktrees', () => planWorktrees(repo, context))
  if (opt.checkout) context.section('Checkout', () => planCheckout(repo, context))
  if (opt.branches || repo.worktreeBranches.size)
    context.section('Local branches', () => planBranches(repo, context))
  if (opt.stashes) context.section('Stashes', () => planStashes(repo.git, context))
}

function inspectRepository(root, { base, tip }) {
  const current = process.cwd()
  const git = gitAt(root)
  const list = trees(git)
  const primary = list[0]
  if (!primary || primary.bare || realpathSync(primary.worktree) !== root)
    throw Error(`Repository changed at ${root}`)
  const active = list.find((t) => current === t.worktree || current.startsWith(t.worktree + sep))
  if (git('rev-parse', '--verify', `refs/remotes/origin/${base}`) !== tip)
    throw Error('Origin changed during the scan. Preview again.')
  const baseRef = `refs/heads/${base}`
  const occupied = new Set(list.map((t) => t.branch))
  const merged = new Set(
    git('for-each-ref', `--merged=${tip}`, '--format=%(refname)', 'refs/heads').split('\n'),
  )
  const branches = git(
    'for-each-ref',
    '--format=%(refname) %(objectname) %(committerdate:unix)',
    'refs/heads',
  ).split('\n')

  return {
    worktreeBranches: new Set(),
    tip,
    primary,
    root,
    git,
    list,
    active,
    base,
    baseRef,
    occupied,
    merged,
    branches,
  }
}

function planWorktrees(repo, context) {
  for (const tree of repo.list.slice(1)) context.attempt(() => planWorktree(repo, tree, context))
}

function planWorktree(repo, tree, { opt, action, report, old }) {
  const { active, git, occupied, worktreeBranches } = repo
  if (tree === active) return report('Kept current worktree', tree.worktree)
  if (tree.locked) return report('Kept locked worktree', tree.worktree)
  if (tree.prunable || !tree.HEAD) return report('Skipped unavailable worktree', tree.worktree)
  const worktreeGit = gitAt(tree.worktree)
  if (!oldRef(old, worktreeGit, 'HEAD', worktreeGit('log', '-1', '--format=%ct'))) return
  if (busy(tree.worktree)) return report('Kept busy worktree', tree.worktree)
  const dirty = !clean(worktreeGit, true)
  const detached = !tree.branch && !git('for-each-ref', '--contains', tree.HEAD, 'refs/heads')
  if (!opt.force && (dirty || detached))
    return report('Kept dirty or detached worktree', tree.worktree)
  const snapshot = checkoutSnapshot(worktreeGit, tree.worktree, true)
  const branch = tree.branch?.slice(11) ?? 'detached HEAD'
  const warning = dirty ? ' · discards local or ignored files' : ''
  action(
    `remove worktree ${tree.worktree} (${branch} @ ${tree.HEAD.slice(0, 10)})${warning}`,
    () => removeWorktree(git, tree, worktreeGit, snapshot, opt.force),
    [],
    [tree.HEAD, snapshot],
  )
  occupied.delete(tree.branch)
  if (tree.branch) worktreeBranches.add(tree.branch)
}

function removeWorktree(git, tree, worktreeGit, snapshot, force) {
  if (
    busy(tree.worktree) ||
    worktreeGit('rev-parse', 'HEAD') !== tree.HEAD ||
    worktreeGit('rev-parse', '--symbolic-full-name', 'HEAD') !== (tree.branch ?? 'HEAD') ||
    realpathSync(tree.worktree) !== tree.worktree ||
    checkoutSnapshot(worktreeGit, tree.worktree, true) !== snapshot
  )
    throw Error(`Changed ${tree.worktree}`)
  git('worktree', 'remove', ...(force ? ['--force'] : []), '--', tree.worktree)
  if (existsSync(tree.worktree) || trees(git).some((item) => item.worktree === tree.worktree))
    throw Error(`Still present ${tree.worktree}`)
}

function planCheckout(repo, { opt, report, action }) {
  const { root, primary, baseRef, occupied, git, base, branches, tip } = repo
  if (!primary.branch) return report('Kept detached HEAD', primary.HEAD.slice(0, 10))
  if (primary.branch !== baseRef && occupied.has(baseRef))
    return report(`Kept ${primary.branch.slice(11)} · ${base} is checked out elsewhere`)
  const discard = opt.hardcore && primary.branch === baseRef
  const changes = discard ? checkoutStatus(git) : ''
  if (primary.branch === baseRef && !changes) return report('Already on', base)
  if (changes && busy(root)) return report('Kept busy checkout', root)
  if (!discard && !clean(git)) return report('Kept dirty checkout', primary.branch.slice(11))
  assertNoGitOperation(git, root)
  const localBase = branches.find((line) => line.startsWith(`${baseRef} `))
  const snapshot = checkoutSnapshot(git, root, false)
  action(
    discard
      ? `discard uncommitted changes on ${base} · keep local HEAD ${primary.HEAD.slice(0, 10)}`
      : `switch from ${primary.branch.slice(11)} to ${base}`,
    () => {
      verifyCheckout(repo, snapshot)
      if (discard) discardChanges(repo, changes)
      else switchToBase(repo, localBase)
    },
    describeChanges(changes),
    [primary.HEAD, snapshot, localBase ?? tip],
  )
  if (primary.branch !== baseRef) occupied.delete(primary.branch)
}

function assertNoGitOperation(git, root) {
  for (const state of [
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'BISECT_START',
    'rebase-apply',
    'rebase-merge',
    'sequencer',
  ])
    if (existsSync(resolve(root, git('rev-parse', '--git-path', state))))
      throw Error(`Operation in progress at ${root}`)
}

function describeChanges(changes) {
  if (!changes) return []
  return changes.split('\n').map((line) => {
    const remove = line.startsWith('??') || line.startsWith('A')
    return `${remove ? 'delete' : 'restore HEAD'} · ${line}`
  })
}

function verifyCheckout({ git, root, primary }, snapshot) {
  if (
    git('rev-parse', 'HEAD') !== primary.HEAD ||
    git('symbolic-ref', 'HEAD') !== primary.branch ||
    checkoutSnapshot(git, root, false) !== snapshot
  )
    throw Error('Checkout changed')
}

function discardChanges({ git, root }, changes) {
  if (busy(root) || checkoutStatus(git) !== changes) throw Error('Checkout changed or busy')
  git('clean', '-fd')
  git('reset', '--hard', 'HEAD')
}

function switchToBase({ git, base, baseRef }, localBase) {
  if (localBase) git('switch', '--no-guess', '--no-overwrite-ignore', base)
  else git('switch', '--no-overwrite-ignore', '--track', `origin/${base}`)
  if (git('symbolic-ref', 'HEAD') !== baseRef) throw Error('Unexpected branch')
}

function planBranches(repo, context) {
  for (const line of repo.branches) context.attempt(() => planBranch(repo, line, context))
}

function planBranch(repo, line, { opt, old, report, action }) {
  const { baseRef, occupied, active, git, merged, worktreeBranches } = repo
  const [ref, sha, date] = line.split(' ')
  if (
    !ref ||
    (!opt.branches && !worktreeBranches.has(ref)) ||
    ref === baseRef ||
    occupied.has(ref) ||
    ref === active?.branch ||
    !oldRef(old, git, ref, date)
  )
    return
  if (!opt.force && !merged.has(ref)) return report('Kept unmerged', ref)
  const name = ref.slice(11)
  const status = merged.has(ref) ? 'merged into' : 'UNMERGED against'
  action(
    `delete branch ${name} (${sha.slice(0, 10)} · ${status} origin/${baseRef.slice(11)})`,
    () => deleteBranch(git, ref, sha, opt.force),
    [],
    sha,
  )
}

function deleteBranch(git, ref, sha, force) {
  if (git('rev-parse', ref) !== sha) throw Error(`Changed ${ref}`)
  git('branch', force ? '-D' : '-d', '--', ref.slice(11))
  if (git('for-each-ref', '--format=%(refname)', ref).split('\n').includes(ref))
    throw Error(`Still present ${ref}`)
}

function planStashes(git, context) {
  const entries = git('stash', 'list', '--format=%H %ct %gs').split('\n')
  // Drop older stashes first so the remaining stash numbers stay valid.
  for (let i = entries.length - 1; i >= 0; i--)
    context.attempt(() => planStash(git, `stash@{${i}}`, entries[i], context))
}

function planStash(git, ref, line, { old, action }) {
  const [sha, date, ...message] = line.split(' ')
  if (!sha || !old(Number(date) * 1000)) return
  action(
    `drop ${ref} (${sha.slice(0, 10)}) · ${message.join(' ')}`,
    () => dropStash(git, ref, sha),
    [],
    sha,
  )
}

function dropStash(git, ref, sha) {
  if (git('rev-parse', ref) !== sha) throw Error(`Changed ${ref}`)
  git('stash', 'drop', ref)
}

function oldRef(old, g, ref, fallback) {
  const entry = g('reflog', 'show', '-1', '--date=unix', '--format=%gD', ref)
  return old(Number(entry.match(/@\{(\d+)\}$/)?.[1] ?? fallback) * 1000)
}

function trees(git) {
  return git('worktree', 'list', '--porcelain', '-z')
    .split('\0\0')
    .filter(Boolean)
    .map((block) =>
      Object.fromEntries(
        block.split('\0').map((line) => {
          const i = line.indexOf(' ')
          return i < 0 ? [line, true] : [line.slice(0, i), line.slice(i + 1)]
        }),
      ),
    )
}

function clean(git, ignored = false) {
  return !checkoutStatus(git, ignored)
}

function checkoutStatus(git, ignored = false) {
  return git(
    'status',
    '--porcelain',
    '--no-renames',
    '--untracked-files=all',
    '--ignore-submodules=none',
    ...(ignored ? ['--ignored=matching'] : []),
  )
}

// A porcelain status alone cannot distinguish two edits to the same path.
function checkoutSnapshot(git, root, ignored) {
  const hash = createHash('sha256')
  hash.update(git('diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '-z'))
  const status = git(
    'status',
    '--porcelain',
    '-z',
    '--no-renames',
    '--untracked-files=all',
    '--ignore-submodules=none',
    ...(ignored ? ['--ignored=traditional'] : []),
  )
  for (const line of status.split('\0')) {
    if (!line) continue
    const stat = lstatSync(join(root, line.slice(3)), { bigint: true, throwIfNoEntry: false })
    hash.update(JSON.stringify(line))
    if (stat) hash.update([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'))
  }
  return hash.digest('hex')
}

function busy(path) {
  const output = execFileSync('lsof', ['-nP', '-u', String(process.getuid()), '-F0fn'], {
    encoding: 'utf8',
    maxBuffer: 32 << 20,
  })
  const paths = output
    .split('\0')
    .filter((field) => field.startsWith('n'))
    .map((field) => field.slice(1))
  if (!paths.includes(process.cwd())) throw Error('Cannot verify open files and active directories')
  return paths.some((dir) => dir === path || dir.startsWith(path + sep))
}

function gitOptions(cwd) {
  const env = { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
  for (const key of Object.keys(env))
    if (/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|NAMESPACE)$/.test(key))
      delete env[key]
  return { cwd, env, encoding: 'utf8', maxBuffer: 32 << 20 }
}

function gitAt(cwd) {
  const options = { ...gitOptions(cwd), stdio: ['ignore', 'pipe', 'pipe'] }
  return (...args) => execFileSync('git', args, options).replace(/\n$/, '')
}

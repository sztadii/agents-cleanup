import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const execAsync = promisify(execFile)
const concurrency = 4
const fetchOptions = ['--no-tags', '--no-recurse-submodules', '--no-write-fetch-head']

export async function cleanRepositories(dirs, context) {
  const roots = new Set()
  for (const dir of dirs) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      if (lstatSync(join(path, '.git'), { throwIfNoEntry: false })?.isDirectory())
        roots.add(realpathSync(path))
    }
  }

  const paths = [...roots]
  for (let i = 0; i < paths.length; i += concurrency) {
    const batch = paths.slice(i, i + concurrency)
    const bases = await Promise.all(batch.map(defaultBranch))
    for (const [index, root] of batch.entries()) cleanRepository(root, bases[index], context)
  }
}

async function defaultBranch(root) {
  const run = (...args) => execAsync('git', args, gitOptions(root))
  const { stdout: remotes } = await run('remote')
  if (!remotes.split('\n').includes('origin')) return

  const { stdout } = await run('ls-remote', '--symref', 'origin', 'HEAD')
  const base = stdout.match(/^ref: refs\/heads\/(.+)\tHEAD$/m)?.[1]
  if (!base) throw Error(`Unknown origin HEAD at ${root}`)

  return base
}

function cleanRepository(root, base, context) {
  const git = gitAt(root)
  const [primary, ...linked] = trees(git)
  if (!primary || primary.bare || realpathSync(primary.worktree) !== root)
    throw Error(`Repository changed at ${root}`)

  const baseRef = base ? `refs/heads/${base}` : primary.branch
  const occupied = new Set()
  const recent = new Set()
  for (const tree of linked) {
    if (!planWorktree(git, tree, recent, context)) occupied.add(tree.branch)
  }

  const refs = git(
    'for-each-ref',
    '--format=%(refname) %(objectname) %(committerdate:unix)',
    'refs/heads',
  )
  if (!refs) return

  const oldHead = checkHead(git, recent, context)
  for (const line of refs.split('\n')) {
    const [ref, sha, date] = line.split(' ')
    if (ref === baseRef || occupied.has(ref) || recent.has(ref) || !oldRef(git, ref, date, context))
      continue

    let checkout
    if (ref === primary.branch) {
      if (!oldHead) continue
      checkout = planCheckout(git, primary, base, occupied.has(baseRef), context.old)
      if (!checkout) continue
    }

    context.add('branches', () => {
      checkout?.()
      if (git('rev-parse', ref) !== sha) throw Error(`Changed ${ref}`)
      git('branch', '-D', '--', ref.slice(11))
    })
  }
}

function planWorktree(git, tree, recent, context) {
  if (tree.prunable || !tree.HEAD) return

  const worktreeGit = gitAt(tree.worktree)
  if (!checkHead(worktreeGit, recent, context)) return
  const snapshot = checkoutSnapshot(worktreeGit, tree.worktree, true)
  if (!context.old(snapshot.modified)) return

  context.add('worktrees', () => {
    verifyCheckout(worktreeGit, tree, snapshot, true)
    git('worktree', 'remove', '--force', ...(tree.locked ? ['--force'] : []), '--', tree.worktree)
    if (existsSync(tree.worktree)) throw Error(`Still present ${tree.worktree}`)
  })

  return true
}

function planCheckout(git, primary, base, baseInUse, old) {
  const root = primary.worktree
  const snapshot = checkoutSnapshot(git, root, false)
  if (!old(snapshot.modified)) return
  assertNoGitOperation(git, root)
  const detach = snapshot.dirty || baseInUse

  return () => {
    const create = !detach && !git('branch', '--list', '--', base)
    if (create)
      git('fetch', ...fetchOptions, 'origin', `refs/heads/${base}:refs/remotes/origin/${base}`)

    verifyCheckout(git, primary, snapshot, false)

    // Detaching keeps primary checkout edits intact when deleting its branch.
    if (detach) git('switch', '--detach')
    else if (create) git('switch', '--no-overwrite-ignore', '--track', `origin/${base}`)
    else git('switch', '--no-guess', '--no-overwrite-ignore', base)
  }
}

function verifyCheckout(git, tree, snapshot, ignored) {
  if (
    git('rev-parse', 'HEAD') !== tree.HEAD ||
    git('rev-parse', '--symbolic-full-name', 'HEAD') !== (tree.branch ?? 'HEAD') ||
    realpathSync(tree.worktree) !== tree.worktree ||
    checkoutSnapshot(git, tree.worktree, ignored).hash !== snapshot.hash
  )
    throw Error(`Changed ${tree.worktree}`)
}

function assertNoGitOperation(git, root) {
  const dir = git('rev-parse', '--absolute-git-dir')
  const states = [
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'BISECT_START',
    'rebase-apply',
    'rebase-merge',
    'sequencer',
  ]
  if (states.some((state) => existsSync(join(dir, state))))
    throw Error(`Operation in progress at ${root}`)
}

function checkHead(git, recent, context) {
  if (!context.days) return true
  // Switching to an existing branch leaves its own reflog unchanged.
  const entries = git('reflog', 'show', '--date=unix', '--format=%gD %gs', 'HEAD')
  for (const line of entries.split('\n')) {
    const match = line.match(/@\{(\d+)\} checkout: moving from (\S+) to (\S+)$/)
    if (match && !context.old(Number(match[1]) * 1000)) {
      recent.add(`refs/heads/${match[2]}`)
      recent.add(`refs/heads/${match[3]}`)
    }
  }
  const date = entries.match(/^HEAD@\{(\d+)\}/)?.[1] ?? git('log', '-1', '--format=%ct')
  return context.old(Number(date) * 1000)
}

function oldRef(git, ref, fallback, { old, days }) {
  if (!days) return true
  const entry = git('reflog', 'show', '-1', '--date=unix', '--format=%gD', ref)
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
  let modified = 0
  for (const line of status.split('\0')) {
    if (!line) continue
    let path = join(root, line.slice(3))
    let stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    // A deleted file leaves its last change on the containing directory.
    while (!stat && path !== root) {
      path = dirname(path)
      stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    }
    modified = Math.max(modified, Number(stat.mtimeMs))
    hash.update(JSON.stringify(line))
    hash.update([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'))
  }
  return { hash: hash.digest('hex'), modified, dirty: Boolean(status) }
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

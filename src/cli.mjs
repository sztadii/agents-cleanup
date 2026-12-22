import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { parseArgs, styleText } from 'node:util'
import { cleanRepositories } from './git.mjs'
import { preview } from './preview.mjs'
import { cleanSessions } from './sessions.mjs'

export async function main(args = process.argv.slice(2)) {
  const opt = parseOptions(args)
  const output = createOutput(opt)
  const cutoff = Date.now() - Number(opt.days) * 86400000
  const old = (time) => !Number(opt.days) || (time > 0 && time <= cutoff)
  const context = { opt, old, ...output }

  output.heading(opt.apply ? 'Applying selected actions' : 'Preview only · Add --apply to execute')
  if (opt.gitRequested && (opt.codex || opt.claude))
    output.report(
      'Session cleanup is global, including sessions outside the selected repositories.',
    )
  if (opt.gitRequested) await cleanRepositories(context)
  for (const provider of ['codex', 'claude']) {
    if (!opt[provider]) continue
    output.group(provider === 'codex' ? 'Codex' : 'Claude Code', () =>
      cleanSessions(provider, context),
    )
  }
  output.summary()
}

function parseOptions(args) {
  const command = ['check', 'apply'].includes(args[0]) ? args[0] : undefined
  const gitActions = ['worktrees', 'branches', 'checkout', 'stashes']
  const flags = [...gitActions, 'codex', 'claude', 'apply', 'force', 'soft', 'hardcore']
  const { values: cli } = parseArgs({
    args: command ? args.slice(1) : args,
    options: {
      'codex-catalog': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      ...Object.fromEntries(flags.map((name) => [name, { type: 'boolean' }])),
      repo: { type: 'string', multiple: true },
      'repos-dir': { type: 'string', multiple: true },
      days: { type: 'string' },
    },
  })
  if (cli.help) usage()
  if (command === 'check' && cli.apply) usage('Cannot combine check with --apply.')
  const catalogOnly = cli['codex-catalog']
  if (
    catalogOnly &&
    Object.keys(cli).some((key) => !['codex-catalog', 'apply', 'days'].includes(key))
  )
    usage('--codex-catalog only supports --days and --apply.')
  const config = catalogOnly ? undefined : readConfig(flags)
  if (!config && !args.length) usage()
  if (config && (cli.repo || cli['repos-dir'])) {
    delete config.repo
    delete config['repos-dir']
  }
  const opt = { ...config, ...cli }
  if (catalogOnly) opt.codex = true
  if (command) opt.apply = command === 'apply'
  if (cli.apply || (config?.apply && opt.apply)) opt.directApply = true
  if (opt.repo && opt['repos-dir']) usage('Choose one repository selector.')
  if (opt['repos-dir']?.some((dir) => !dir)) usage('Expected a repository directory.')
  if (opt.soft && (opt.hardcore || opt.force))
    usage('--soft cannot be combined with --hardcore or --force.')
  if (opt.soft || opt.hardcore) {
    opt.worktrees = true
    opt.branches = true
    if (!opt.repo) {
      opt['repos-dir'] ??= ['.']
      opt.codex = true
      opt.claude = true
    }
  }
  if (opt.hardcore) {
    opt.checkout = true
    opt.force = true
    opt.stashes = true
  }
  opt.days ??= opt.hardcore ? '0' : '7'
  const gitRequested = gitActions.some((key) => opt[key])
  if (!gitRequested && !opt.codex && !opt.claude) usage('Select an action.')
  if (!/^\d+$/.test(opt.days) || Number(opt.days) > 100000) usage('Invalid --days.')
  if (opt.repo && (opt.codex || opt.claude))
    usage('Sessions are global. Run them separately from repository selectors.')
  return { ...opt, gitRequested }
}

function readConfig(flags) {
  const file = 'agents-cleanup.json'
  let config
  try {
    config = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw Error(`${file}: ${error.message}`, { cause: error })
  }
  if (!config || typeof config !== 'object' || Array.isArray(config))
    throw Error(`${file}: expected a JSON object.`)
  const options = {}
  for (const [key, value] of Object.entries(config)) {
    if (flags.includes(key) && typeof value === 'boolean') {
      if (value) options[key] = true
    } else if (key === 'days' && Number.isInteger(value)) {
      options.days = String(value)
    } else if (key === 'repo' || key === 'repos-dir') {
      const paths = Array.isArray(value) ? value : [value]
      if (!paths.length) throw Error(`${file}: expected at least one path for ${key}.`)
      options[key] = paths.map((path) => {
        if (path === '~') return homedir()
        if (typeof path === 'string') {
          if (path.startsWith('~/')) return join(homedir(), path.slice(2))
          if (isAbsolute(path)) return path
        }
        throw Error(`${file}: expected absolute paths or ~/ paths for ${key}.`)
      })
    } else {
      throw Error(`${file}: unknown option or invalid value for ${key}.`)
    }
  }
  return options
}

function createOutput(opt) {
  const { apply } = opt
  const plan = opt.directApply ? null : preview(opt)
  const queue = []
  let groupName
  function log(...args) {
    if (apply) queue.push(() => console.log(...args))
    else console.log(...args)
  }
  let count = 0
  let errors = 0
  const heading = (title) => log(`\n${styleText('bold', title)}`)
  let pending
  let reports = 0
  function group(title, fn) {
    groupName = title
    heading(title)
    pending = []
    attempt(fn)
    if (pending) log('  No changes')
    pending = undefined
  }
  function detail(...args) {
    if (pending) pending.push(args)
    else log(...args)
  }
  function flush() {
    if (!pending) return
    for (const args of pending) log(...args)
    pending = undefined
  }
  function report(...args) {
    reports++
    detail(`    ${styleText('yellow', '–')}`, ...args)
  }
  function attempt(fn) {
    try {
      return fn()
    } catch (error) {
      flush()
      errors++
      console.error(styleText('red', '  !'), error.message)
      process.exitCode = 1
    }
  }
  function section(title, fn) {
    const before = count + errors + reports
    detail(styleText('bold', `  ${title}`))
    attempt(fn)
    if (count + errors + reports === before) detail('    No changes')
  }
  function action(label, run, paths = [], state) {
    plan?.record(groupName, label, paths, state)
    flush()
    if (apply) queue.push(run)
    count++
    log(`    ${apply ? styleText('green', '✓') : styleText('cyan', '→')}`, label)
    for (const path of paths) log(`      ${path}`)
  }
  function summary() {
    if (errors && apply) throw Error('Scan failed. Nothing was applied.')
    if (!errors) plan?.verify()
    heading([count, apply ? 'completed' : 'planned', '·', errors, 'errors'].join(' '))
    for (const run of queue) run()
  }
  return { heading, group, report, attempt, section, action, summary }
}

function usage(error) {
  if (error) console.error(styleText('red', error))
  const title = (text) => styleText('bold', text)
  const row = (flag, text, color = 'cyan') => `  ${styleText(color, flag.padEnd(20))}${text}`
  console.log(`
${title('agents-cleanup')} ${styleText('dim', '[check|apply] [actions] [options]')}
${styleText('green', 'Preview by default')} · Use --apply to run immediately or the apply command to verify the last preview.
Setting "apply": true in ./agents-cleanup.json skips preview verification. Use check to preview only.
Use absolute paths or ~ for your home directory in repo and repos-dir in the configuration file.

${title('Actions')}
${row('--worktrees', 'Remove clean, unused worktrees and their merged branches')}
${row('--branches', 'Delete local branches merged into the default branch')}
${row('--checkout', 'Switch a clean checkout to the default branch')}
${row('--stashes', 'Drop stash entries')}
${row('--codex', 'Delete inactive Codex sessions and related files globally')}
${row('--codex-catalog', 'Mark missing local sessions in the desktop catalog only (ignores config)')}
${row('--claude', 'Delete inactive Claude sessions and related files globally')}

${title('Repositories')}
${row('--repo PATH', 'Select a repo, including hidden ones (repeatable)')}
${row('--repos-dir PATH', 'Scan repos directly under PATH (repeatable)')}

${title('Options')}
${row('-h, --help', 'Show help without reading configuration')}
${row('--days N', 'Minimum days (7 by default, 0 for all). Excludes checkout.')}
${row('--force', 'Allow dirty worktrees and unmerged branches', 'yellow')}
${row('--apply', 'Run immediately without verifying a preview', 'yellow')}

${row('--soft', 'Clean unused worktrees, merged branches and inactive sessions')}
${row('--hardcore', 'All actions with --force --days 0 and orphan cleanup', ['bold', 'yellow'])}
                      Both modes scan the current folder by default. Use --repo for Git only.
                      ${styleText('yellow', '--hardcore can discard default-branch edits and unmerged commits.')}

${title('Example')}  ${styleText('cyan', './cleanup.mjs --repo ../repo-abc --worktrees --days 14')}
`)
  process.exit(error ? 2 : 0)
}

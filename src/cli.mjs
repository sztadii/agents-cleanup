import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { parseArgs, styleText } from 'node:util'
import { cleanRepositories } from './git.mjs'
import { preview } from './preview.mjs'
import { cleanSessions, requireIdle } from './sessions.mjs'

export async function main(args = process.argv.slice(2)) {
  const opt = parseOptions(args)
  if (!opt.repo) requireIdle()
  const output = createOutput(opt)
  const cutoff = Date.now() - Number(opt.days) * 86400000
  const old = (time) => !Number(opt.days) || (time > 0 && time <= cutoff)
  const context = { opt, old, ...output }

  output.heading(opt.apply ? 'Applying selected actions' : 'Preview only · Add --apply to execute')
  if (!opt.repo)
    output.report(
      'Session cleanup is global, including sessions outside the selected repositories.',
    )
  await cleanRepositories(context)
  for (const provider of opt.repo ? [] : ['codex', 'claude']) {
    output.group(provider === 'codex' ? 'Codex' : 'Claude Code', () =>
      cleanSessions(provider, context),
    )
  }
  output.summary()
}

function parseOptions(args) {
  const command = ['check', 'apply'].includes(args[0]) ? args[0] : undefined
  const flags = ['apply', 'soft', 'hard']
  const { values: cli } = parseArgs({
    args: command ? args.slice(1) : args,
    options: {
      help: { type: 'boolean', short: 'h' },
      ...Object.fromEntries(flags.map((name) => [name, { type: 'boolean' }])),
      repo: { type: 'string', multiple: true },
      'repos-dir': { type: 'string', multiple: true },
      days: { type: 'string' },
    },
  })
  if (cli.help) usage()
  if (command === 'check' && cli.apply) usage('Cannot combine check with --apply.')
  const config = readConfig(flags)
  if (!config && !args.length) usage()
  if (config && (cli.repo || cli['repos-dir'])) {
    delete config.repo
    delete config['repos-dir']
  }
  if (config && (cli.soft || cli.hard)) {
    delete config.soft
    delete config.hard
  }
  const opt = { ...config, ...cli }
  if (command) opt.apply = command === 'apply'
  if (cli.apply || (config?.apply && opt.apply)) opt.directApply = true
  if (opt.repo && opt['repos-dir']) usage('Choose one repository selector.')
  if (opt['repos-dir']?.some((dir) => !dir)) usage('Expected a repository directory.')
  if (opt.soft && opt.hard) usage('--soft cannot be combined with --hard.')
  if (!opt.soft && !opt.hard) usage('Choose --soft or --hard.')
  if (!opt.repo) opt['repos-dir'] ??= ['.']
  opt.days ??= opt.hard ? '0' : '7'
  if (!/^\d+$/.test(opt.days) || Number(opt.days) > 100000) usage('Invalid --days.')
  return opt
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
    if (apply && !opt.repo) requireIdle()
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
${title('agents-cleanup')} ${styleText('dim', '[check|apply] (--soft | --hard) [options]')}
${styleText('green', 'Preview by default')} · Add --apply to run immediately or use apply to verify the last preview.
Setting "apply": true in ./agents-cleanup.json skips preview verification. Use check to preview only.

${title('Modes')}
${row('--soft', 'Clean unused worktrees, merged branches and sessions (default age 7 days)')}
${row('--hard', 'Also switch to the default branch, drop stashes and clean orphaned files (all ages)', 'yellow')}
                      ${styleText('yellow', '--hard can discard default-branch edits, dirty worktrees and unmerged commits.')}

Both modes scan the current folder and clean sessions globally. Use --repo for Git only.

${title('Repositories')}
${row('--repo PATH', 'Select a repo, including hidden ones (repeatable)')}
${row('--repos-dir PATH', 'Scan repos directly under PATH (repeatable)')}

${title('Options')}
${row('-h, --help', 'Show help without reading configuration')}
${row('--days N', 'Minimum age in days (soft 7, hard 0). Excludes checkout.')}
${row('--apply', 'Run immediately without verifying a preview', 'yellow')}

${title('Example')}  ${styleText('cyan', './cleanup.mjs --soft --repo ../repo-abc --days 14')}
`)
  process.exit(error ? 2 : 0)
}

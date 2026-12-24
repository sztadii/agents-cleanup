import { parseArgs } from 'node:util'
import { cleanRepositories } from './git.mjs'
import { cleanClaude } from './providers/claude.mjs'
import { cleanCodex } from './providers/codex.mjs'

export async function main(args = process.argv.slice(2)) {
  const { help, dirs, days, apply } = parseOptions(args)
  if (help) return printHelp()

  const cutoff = Date.now() - days * 86400000
  const counts = { branches: 0, worktrees: 0, codex: 0, claude: 0 }
  const queue = []
  const context = {
    days,
    old: (time) => days === 0 || time < cutoff,
    add(kind, remove) {
      counts[kind]++
      if (apply) queue.push(remove)
    },
  }
  await cleanRepositories(dirs, context)
  cleanCodex(context)
  cleanClaude(context)
  for (const remove of queue) remove()

  print(
    apply ? 'Removed' : 'To remove',
    `Branches: ${counts.branches}`,
    `Worktrees: ${counts.worktrees}`,
    `Codex sessions: ${counts.codex}`,
    `Claude Code sessions: ${counts.claude}`,
  )
}

function parseOptions(args) {
  const command = ['check', 'apply'].includes(args[0]) ? args[0] : undefined
  const flags = parseArgs({
    args: command ? args.slice(1) : args,
    options: {
      help: { type: 'boolean', short: 'h' },
      apply: { type: 'boolean' },
      'repos-dir': { type: 'string', multiple: true, default: ['.'] },
      days: { type: 'string', default: '7' },
    },
  }).values
  return flags.help ? { help: true } : validateOptions(command, flags)
}

function validateOptions(command, flags) {
  const dirs = flags['repos-dir']
  const days = Number(flags.days)
  if (command === 'check' && flags.apply) throw Error('Cannot combine check with --apply.')
  if (dirs.includes('')) throw Error('Expected a repository directory.')
  if (!/^\d+$/.test(flags.days) || days > 100000) throw Error('Invalid --days.')
  return { dirs, days, apply: command === 'apply' || flags.apply }
}

function printHelp() {
  print(
    'agents-cleanup [check|apply] [--repos-dir PATH] [--days N]',
    '',
    'Count by default. Use apply or --apply to delete immediately.',
    '--repos-dir PATH  Repository folder (repeatable, default: current folder)',
    '--days N          Older than N days (default: 7). Use 0 for all ages.',
    '',
    'Sessions are global. Cleanup can remove active sessions, dirty worktrees and unmerged branches.',
  )
}

function print(...lines) {
  console.log(lines.join('\n'))
}

import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function preview(opt) {
  const dir = join(homedir(), '.cache', 'agents-cleanup')
  const file = join(dir, 'preview')
  const options = Object.entries(opt)
    .filter(([key]) => key !== 'apply')
    .sort()
  const hash = createHash('sha256')
  const record = (...items) => hash.update(`${JSON.stringify(items)}\n`)
  record(process.cwd(), options)

  function verify() {
    const digest = hash.digest('hex')
    const temp = join(dir, randomUUID())
    if (!opt.apply) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(temp, digest, { flag: 'wx', mode: 0o600 })
      renameSync(temp, file)
      return
    }
    // Claim the preview once, even when two apply commands race.
    try {
      renameSync(file, temp)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      throw Error('Missing preview. Run agents-cleanup check with the same options first.')
    }
    try {
      if (readFileSync(temp, 'utf8') !== digest)
        throw Error('Plan changed. Run agents-cleanup check again with the same options.')
    } finally {
      unlinkSync(temp)
    }
  }
  return { record, verify }
}

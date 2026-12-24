import { existsSync, lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

export function cleanSessions({ name, dir, transcripts, related }, { old, add }) {
  if (!existsSync(dir)) return
  const home = realpathSync(dir)
  const sessions = Map.groupBy(transcripts(home), (item) => item.id)
  for (const [id, matches] of sessions) {
    if (matches.length !== 1) throw Error(`Ambiguous session ${id}`)
    const [item] = matches
    const stat = inspect(item.path)
    if (!stat || stat.directory || !old(stat.mtimeMs)) continue

    const entries = sessionFiles(related(home, item))
    add(name, () => {
      if (
        !isDeepStrictEqual(stat, inspect(item.path)) ||
        !isDeepStrictEqual(entries, sessionFiles(related(home, item)))
      )
        throw Error(`Session changed ${id}`)
      unlinkSync(item.path)
      removeSessionFiles(entries)
    })
  }
}

export function list(dir) {
  return inspect(dir)?.directory ? readdirSync(dir, { withFileTypes: true }) : []
}

export function transcript(file, id) {
  if (!file.isFile()) throw Error(`Unexpected transcript: ${file.name}`)
  return { id, path: join(file.parentPath, file.name) }
}

function sessionFiles({ files, directories = [] }) {
  const entries = []
  for (const path of [...files, ...directories]) {
    const entry = inspect(path)
    if (!entry) continue
    if (entry.directory !== directories.includes(path))
      throw Error(`Unexpected session path type: ${path}`)
    collect(entry, entries)
  }
  return entries
}

function collect(entry, entries) {
  const { path } = entry
  if (entry.directory) {
    for (const child of readdirSync(path).sort()) {
      const nested = inspect(join(path, child))
      if (!nested || nested.dev !== entry.dev) throw Error(`Unexpected session path: ${path}`)
      collect(nested, entries)
    }
  }
  entries.push(entry)
}

function inspect(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return
  if (realpathSync(path) !== path || (!stat.isDirectory() && !stat.isFile()))
    throw Error(`Unsafe session path: ${path}`)
  const { dev, ino, size, mtimeMs, ctimeMs } = stat
  return { path, dev, ino, size, mtimeMs, ctimeMs, directory: stat.isDirectory() }
}

function removeSessionFiles(entries) {
  for (const entry of entries) {
    const current = inspect(entry.path)
    if (!current) continue
    if (
      current.dev !== entry.dev ||
      current.ino !== entry.ino ||
      current.directory !== entry.directory
    )
      throw Error(`Replaced session path: ${entry.path}`)
    if (entry.directory) {
      rmdirSync(entry.path)
    } else {
      if (!isDeepStrictEqual(entry, current)) throw Error(`Changed session file: ${entry.path}`)
      unlinkSync(entry.path)
    }
  }
}

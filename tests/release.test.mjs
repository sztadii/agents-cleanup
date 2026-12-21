import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeCommits } from '@semantic-release/commit-analyzer'
import { generateNotes } from '@semantic-release/release-notes-generator'
import config from '../release.config.mjs'

const plugins = Object.fromEntries(config.plugins)
const commits = (...types) =>
  types.map((type, index) => ({
    message: `[${type}] change ${index}`,
    hash: String(index).repeat(40),
  }))

function analyze(...types) {
  return analyzeCommits(plugins['@semantic-release/commit-analyzer'], {
    commits: commits(...types),
    logger: { log() {} },
  })
}

test('release uses the highest applicable commit category', async () => {
  assert.equal(await analyze('docs', 'test', 'ci', 'style', 'build', 'chore', 'refactor'), null)
  assert.equal(await analyze('fix'), 'patch')
  assert.equal(await analyze('performance'), 'patch')
  assert.equal(await analyze('fix', 'feature', 'docs'), 'minor')
  assert.equal(await analyze('feature', 'breaking', 'fix'), 'major')
})

test('GitHub release notes include only release categories', async () => {
  assert.ok(plugins['@semantic-release/github'])
  assert.ok(!plugins['@semantic-release/npm'])
  const notes = await generateNotes(plugins['@semantic-release/release-notes-generator'], {
    commits: commits('breaking', 'feature', 'fix', 'performance', 'docs'),
    options: { repositoryUrl: 'https://github.com/sztadii/agents-cleanup' },
    lastRelease: { gitTag: 'v0.0.1' },
    nextRelease: { version: '1.0.0', gitTag: 'v1.0.0' },
    cwd: process.cwd(),
  })
  for (const i of [0, 1, 2, 3]) assert.ok(notes.includes(`change ${i}`))
  assert.ok(!notes.includes('change 4'))
})

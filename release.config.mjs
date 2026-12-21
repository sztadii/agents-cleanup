const parserOpts = {
  headerPattern: /^\[([a-z]+)\] (.+)$/,
  headerCorrespondence: ['type', 'subject'],
}

const categories = {
  breaking: { release: 'major', title: 'Breaking changes' },
  feature: { release: 'minor', title: 'Features' },
  fix: { release: 'patch', title: 'Bug fixes' },
  performance: { release: 'patch', title: 'Performance' },
}

export default {
  branches: ['main'],
  plugins: [
    [
      '@semantic-release/commit-analyzer',
      {
        parserOpts,
        releaseRules: [
          { release: false },
          ...Object.entries(categories).map(([type, { release }]) => ({ type, release })),
        ],
      },
    ],
    [
      '@semantic-release/release-notes-generator',
      {
        parserOpts,
        writerOpts: {
          transform({ type, hash }) {
            if (!Object.hasOwn(categories, type)) return
            return { type: categories[type].title, shortHash: hash.slice(0, 7) }
          },
        },
      },
    ],
    [
      '@semantic-release/github',
      { successCommentCondition: false, failCommentCondition: false, releasedLabels: false },
    ],
  ],
}

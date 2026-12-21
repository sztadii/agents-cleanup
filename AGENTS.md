# Repository instructions

## Before every commit

Run `npm run check` and `npm test`. Resolve any failures and rerun both
commands before committing.

## Commit titles

Keep commit titles to 65 characters or fewer, including the prefix and space.
Choose one prefix from the list below, then add a single space and a short
description that starts with a lowercase letter.

**Commit categories**

- `[feature]` — Add new functionality.
- `[fix]` — Correct a bug.
- `[performance]` — Improve speed or reduce resource usage.
- `[refactor]` — Restructure code without changing behavior.
- `[docs]` — Update documentation or instructions.
- `[test]` — Add or update tests.
- `[style]` — Adjust formatting without changing behavior.
- `[build]` — Update dependencies or build tools.
- `[ci]` — Change continuous integration workflows.
- `[chore]` — Handle other routine maintenance.

**Examples**

- `[feature] add scheduled sync for secondary machines`
- `[fix] preserve local changes during sync`
- `[performance] skip unchanged skills during installation`

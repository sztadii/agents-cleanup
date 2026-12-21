# agents-cleanup

Clean up Git repositories and coding agent sessions. Requires Node.js 24.2+, Git and `lsof`.

## Run from GitHub

Choose a tag from [GitHub Releases](https://github.com/sztadii/agents-cleanup/releases).

```sh
npx --ignore-scripts github:sztadii/agents-cleanup#v0.0.1 --worktrees
```

## Install in a project

Add these entries to your `package.json` to run the CLI without a separate clone.

```json
{
  "devDependencies": {
    "agents-cleanup": "github:sztadii/agents-cleanup#v0.0.1"
  },
  "scripts": {
    "cleanup": "agents-cleanup --worktrees"
  }
}
```

Run `npm install` and commit `package-lock.json`. Use `npm run cleanup` to preview and `npm run cleanup -- --apply` to execute.

## Local usage

**Preview first.** Git scans refresh the default branch’s remote-tracking ref in both modes. Review the plan, then repeat with `--apply` to run cleanup.

```sh
./cleanup.mjs --repo ../repo-abc --worktrees
./cleanup.mjs --codex --claude --days 14
./cleanup.mjs --repo ../repo-abc --branches --force
./cleanup.mjs --hardcore --repos-dir ~/projects --repos-dir ~/company-xyz
```

## Repository selection

Git operations default to the current repository. Linked worktrees can be anywhere.

- `--repo PATH` selects one repository, including hidden ones. Repeat for more.
- `--repos-dir PATH` scans only immediate, non-hidden subdirectories. Repeat for more directories.

## Operations

| Flag                  | Action                                                                     |
| --------------------- | -------------------------------------------------------------------------- |
| `--worktrees`         | Remove clean, unused linked worktrees and their eligible merged branches.  |
| `--branches`          | Delete eligible local branches merged into the default branch on `origin`. |
| `--checkout`          | Switch a clean primary checkout to the default branch.                     |
| `--stashes`           | Drop stash entries.                                                        |
| `--codex`, `--claude` | Delete inactive sessions and related files globally.                       |

## Modifiers

- `--days N` sets the minimum age (default 7, 0 disables). Checkout ignores age.
- `--force` allows dirty worktrees and unmerged branches to be removed.

## Hardcore mode

`--hardcore` runs all operations with `--force --days 0` and defaults to `--repos-dir .`. Override the age with `--days N`.

**Sessions are global.** Even with `--repos-dir`, both profiles are scanned for inactive sessions and known orphaned files. Active sessions and open files are skipped. Use `--repo` for Git-only hardcore cleanup.

**Uncommitted changes can be lost.** On the default branch, hardcore also clears staged, unstaged and untracked changes in idle primary checkouts. It preserves ignored files and local commits there. Dirty primary checkouts on other branches are skipped.

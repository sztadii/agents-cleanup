# agents-cleanup

Clean up Git repositories and coding agent sessions. Requires Node.js 24.2+, Git and `lsof`.

## Run from GitHub

Choose a tag from [GitHub Releases](https://github.com/sztadii/agents-cleanup/releases).

```sh
npx --ignore-scripts github:sztadii/agents-cleanup#v1.0.0 --worktrees
```

## Install in a project

Add these entries to your `package.json` to run the CLI without a separate clone.

```json
{
  "devDependencies": {
    "agents-cleanup": "github:sztadii/agents-cleanup#v1.0.0"
  },
  "scripts": {
    "cleanup": "agents-cleanup --worktrees"
  }
}
```

Run `npm install` and commit `package-lock.json`. Use `npm run cleanup` to preview and `npm run cleanup -- --apply` to execute.

## Preview and apply

Run without `--apply` first. Review the plan, then repeat the same command in the same directory with `--apply`. Only the latest successful preview is valid, once. If the plan changes, cleanup stops before deleting anything. Preview again to continue.

```sh
./cleanup.mjs --worktrees
./cleanup.mjs --worktrees --apply
```

Git scans refresh the default branch’s remote-tracking ref in both modes. The CLI stores a fingerprint of the plan in `~/.cache/agents-cleanup/preview`.

## Local examples

```sh
./cleanup.mjs --repo ../repo-abc --worktrees
./cleanup.mjs --codex --claude --days 14
./cleanup.mjs --repo ../repo-abc --branches --force
./cleanup.mjs --soft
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

## Cleanup modes

Both modes scan repositories directly under the current directory by default. Use `--repos-dir` to select other directories or `--repo` for Git-only cleanup. Override the minimum age with `--days N`.

- `--soft` removes clean, unused linked worktrees, local branches merged into the default branch on `origin`, and inactive sessions. The default minimum age is 7 days. It cannot be combined with `--force` or `--hardcore`.
- `--hardcore` runs all actions with `--force --days 0` and also removes known orphaned session files.

**Sessions are global.** Both modes scan Codex and Claude Code profiles unless you use `--repo`. Active sessions and open files are skipped.

Worktree removal and primary checkout cleanup skip directories where `lsof` detects an open file or working directory owned by the current user. An editor tab alone may not keep a file open.

**Uncommitted changes can be lost.** On the default branch, `--hardcore` also clears staged, unstaged and untracked changes in idle primary checkouts. It preserves ignored files and local commits there. Dirty primary checkouts on other branches are skipped.

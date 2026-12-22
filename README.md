# agents-cleanup

`agents-cleanup` helps you reclaim disk space across Git repositories without checking each one by hand.
It’s especially useful with tools like T3 Code, where worktrees and local branches can remain after a task is done.
You can also clear old stashes and inactive Codex and Claude Code sessions.
A single preview lets you review everything selected for removal before anything is deleted.

## Install globally

Requires Node.js 24.2+, Git, `lsof` for worktrees, and `pgrep` for sessions.

```sh
npm install --global github:sztadii/agents-cleanup
```

## Cleanup modes

Choose one mode. Both scan repositories directly under the current directory and clean up Codex and Claude Code sessions globally. Use `--repo` for Git only.

- `--soft` removes clean, unused worktrees, merged branches and sessions with their related files. The default minimum age is 7 days.
- `--hard` also switches clean checkouts to the default branch, drops stashes and removes orphaned session files. It has no age limit by default. **It can discard uncommitted edits on the default branch, dirty worktrees and unmerged branches.**

## Options

| Flag               | What it does                                                                   |
| ------------------ | ------------------------------------------------------------------------------ |
| `--repo PATH`      | Select a repository, including hidden ones (repeatable). Skip session cleanup. |
| `--repos-dir PATH` | Scan repositories directly under PATH (repeatable). Include global sessions.   |
| `--days N`         | Override the minimum age. Use 0 for all ages. Excludes checkout.               |
| `--apply`          | Run immediately without verifying a preview.                                   |
| `-h, --help`       | Show help without reading configuration.                                       |

Close Codex and Claude Code before running cleanup unless you use `--repo` for Git only.

## Examples

Preview soft cleanup for repositories under `~/projects` and global sessions, then apply the same plan.

```sh
agents-cleanup check --soft --repos-dir ~/projects
agents-cleanup apply --soft --repos-dir ~/projects
```

Preview hard cleanup for a single repository, keeping items less than 14 days old. The age limit does not protect uncommitted edits on the default branch.

```sh
agents-cleanup --hard --repo ~/projects/example --days 14
```

## Optional configuration

Save your defaults in `agents-cleanup.json` in the directory where you run the command.

```json
{
  "repos-dir": ["~/projects", "~/company"],
  "soft": true,
  "days": 14,
  "apply": false
}
```

Set either `"soft": true` or `"hard": true`. A command-line mode overrides the configured mode.

```sh
agents-cleanup        # Preview the configured mode
agents-cleanup apply  # Apply the plan after reviewing it
```

**With `"apply": true`, cleanup runs immediately without requiring or verifying a previous preview.**
Use `agents-cleanup check` for a preview only. Review the configuration before running cleanup in an unfamiliar directory.

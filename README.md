# agents-cleanup

`agents-cleanup` helps you reclaim disk space across Git repositories without checking each one by hand.
It’s especially useful with tools like T3 Code, where worktrees and local branches can remain after a task is done.
You can also clear old stashes and inactive Codex and Claude Code sessions.
A single preview lets you review everything selected for removal before anything is deleted.

## Install globally

Requires Node.js 24.2+, Git, and `lsof`.

```sh
npm install --global github:sztadii/agents-cleanup
```

## Flags

Both `--hardcore` and `--soft` scan repositories under the current directory and clean up sessions globally. Use `--repo` for Git only.

| Flag               | What it does                                                  |
| ------------------ | ------------------------------------------------------------- |
| `--hardcore`       | All actions with --force --days 0 and orphan cleanup          |
| `--soft`           | Clean unused worktrees, merged branches and inactive sessions |
| `--repo PATH`      | Select a repo, including hidden ones (repeatable)             |
| `--repos-dir PATH` | Scan repos directly under PATH (repeatable)                   |
| `--worktrees`      | Remove clean, unused worktrees and their merged branches      |
| `--branches`       | Delete local branches merged into the default branch          |
| `--checkout`       | Switch a clean checkout to the default branch                 |
| `--stashes`        | Drop stash entries                                            |
| `--codex`          | Delete inactive Codex sessions and related files globally     |
| `--claude`         | Delete inactive Claude sessions and related files globally    |
| `--days N`         | Minimum days (7 by default, 0 for all). Excludes checkout.    |
| `--force`          | Allow dirty worktrees and unmerged branches                   |
| `--apply`          | Execute the last matching preview once                        |
| `-h, --help`       | Show help without reading configuration                       |

## Examples

Run all Git cleanup actions in one repository without an age limit.
**Warning:** `--hardcore` can discard uncommitted changes, unmerged branches, and stashes.

```sh
agents-cleanup --hardcore --repo ~/projects/my-app
agents-cleanup --hardcore --repo ~/projects/my-app --apply
```

Clean up unused worktrees and merged branches under `~/projects`, plus inactive sessions across all projects.

```sh
agents-cleanup --soft --repos-dir ~/projects
agents-cleanup --soft --repos-dir ~/projects --apply
```

Preview Git cleanup across projects, then apply the reviewed plan.

```sh
agents-cleanup --repos-dir ~/projects --worktrees --branches
agents-cleanup --repos-dir ~/projects --worktrees --branches --apply
```

Preview inactive sessions at least 14 days old.

```sh
agents-cleanup --codex --claude --days 14
```

## Optional configuration

Save your defaults in `agents-cleanup.json` in the directory where you run the command.

```json
{
  "repos-dir": ["~/projects", "~/company"],
  "worktrees": true,
  "branches": true,
  "days": 14,
  "apply": false
}
```

With this file, you can run cleanup without repeating the flags or paths.

```sh
agents-cleanup        # Preview the configured actions
agents-cleanup apply  # Apply the plan after reviewing it
```

**With `"apply": true`, cleanup runs immediately without requiring or verifying a previous preview.**
Use `agents-cleanup check` for a preview only. Review the configuration before running cleanup in an unfamiliar directory.

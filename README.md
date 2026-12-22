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
| `--codex-catalog`  | Mark missing local sessions in the desktop catalog only       |
| `--claude`         | Delete inactive Claude sessions and related files globally    |
| `--days N`         | Minimum days (7 by default, 0 for all). Excludes checkout.    |
| `--force`          | Allow dirty worktrees and unmerged branches                   |
| `--apply`          | Run immediately without verifying a preview                   |
| `-h, --help`       | Show help without reading configuration                       |

## Examples

Run either command as shown to clean up immediately. Omit `--apply` for a preview.
To require a matching preview, run `agents-cleanup check` followed by `agents-cleanup apply` with the same options and leave `"apply"` disabled in the configuration.

Run all Git cleanup actions across repositories under `~/projects` and clean up inactive sessions globally, with no age limit.
**Warning:** `--hardcore` can discard uncommitted changes, unmerged branches, and stashes.

```sh
agents-cleanup --hardcore --repos-dir ~/projects --apply
```

Remove unused worktrees and merged branches across repositories under `~/projects`.

```sh
agents-cleanup --repos-dir ~/projects --worktrees --branches --apply
```

### Repair the ChatGPT desktop session list

Codex cleanup also marks missing local sessions in the desktop catalog. To repair only the list, run the following command. It ignores configuration and leaves transcripts, remote conversations and Git repositories untouched.

```sh
agents-cleanup --codex-catalog --days 0 --apply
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

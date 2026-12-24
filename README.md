# agents-cleanup

Count or remove old local Git branches, linked worktrees and global Codex and Claude Code sessions.
Requires Node.js 24.2+ and Git.

```sh
npm install --global github:sztadii/agents-cleanup
```

## Usage

By default, the command counts matches. `apply` or `--apply` scans again and deletes matches immediately.

**Cleanup can delete active sessions, unmerged branches and worktrees with uncommitted changes.**

```sh
agents-cleanup --repos-dir ~/projects --days 2
agents-cleanup --repos-dir ~/projects --days 2 --apply
```

- `--repos-dir PATH` scans non-hidden repositories directly under PATH. Defaults to the current directory. Repeat for multiple folders. Sessions are always global.
- `--days N` selects items older than N days (default 7). Use `0` for all ages.

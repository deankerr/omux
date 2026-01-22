# omux

A tmux wrapper for agent-developer collaboration. Persistent process management where both AI agents and developers can observe and control long-running commands.

## Install

```bash
bun install
bun link
```

Requires: [tmux](https://github.com/tmux/tmux)

## Usage

```bash
omux run 'bun run dev'          # Start command in tmux (idempotent)
omux list                       # List sessions for this project
omux read 'bun run dev'         # Read last 50 lines of output
omux read 'bun run dev' -n 100  # Read last 100 lines
omux kill 'bun run dev'         # Kill a session
omux killall                    # Kill all project sessions
```

**Commands must be quoted** - this avoids issues with paths, pipes, and special characters.

## How It Works

Sessions are named `omux-{project}-{command-slug}`:
- `{project}` = current directory name
- `{command-slug}` = command with spaces as dashes

```
omux run 'bun run dev'  →  omux-myapp-bun-run-dev
```

This makes sessions **idempotent** - running the same command twice is safe.

## Design

- **Ephemeral** - sessions exist only for the lifetime of the command
- **Command = session name** - predictable, no manual naming
- **No auto-restart** - failures should be visible, not hidden
- **Project-scoped** - only see sessions for current directory

## Non-Goals

- Interactive attachment (use `tmux attach -t <session>` directly if needed)
- Session persistence beyond command lifetime
- Auto-restart or process supervision

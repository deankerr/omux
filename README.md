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
omux run 'bun run dev'              # Start command in tmux (idempotent)
omux run -k 'bun run dev'           # Kill first, then start fresh
omux run -a 'bun run dev'           # Start and attach (read-only)
omux run -k -a 'bun run dev'        # Restart and attach
omux list                            # List sessions for this project
omux list --global                   # List all sessions globally
omux read 'bun run dev'             # Read last 50 lines of output
omux read 'bun run dev' -n 100      # Read last 100 lines
omux attach 'bun run dev'           # Attach to session (read-only)
omux logs 'bun run dev'             # List log files
omux send 'bun run dev' 'r'         # Send input to session
omux kill 'bun run dev'             # Kill a session
omux killall                         # Kill all project sessions
omux killall --global                # Kill all sessions globally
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

- **Isolated** - uses dedicated tmux socket (`-L omux`), won't interfere with your normal tmux
- **Idempotent** - `run` is safe to call repeatedly; respawns dead processes, no-ops live ones
- **Visible failures** - dead processes remain visible with exit status (via `remain-on-exit`)
- **Command = session name** - predictable, no manual naming
- **Project-scoped** - only see sessions for current directory

## How Failures Work

When a process exits, the pane stays around showing the exit status:

```
Pane is dead (status 1, Thu Jan 22 17:54:07 2026)
Pane is dead (signal segv, Thu Jan 22 17:58:44 2026)
```

Running `omux run` again will respawn the process. Use `omux kill` to clean up dead sessions.

## Files

- `~/.cache/omux/tmux.conf` - generated tmux config (sets `remain-on-exit on`)
- Socket: `tmux -L omux` - isolated from your normal tmux server

## Non-Goals

- Auto-restart or process supervision

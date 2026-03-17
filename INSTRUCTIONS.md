# omux - Agent Usage Guide

omux manages long-running processes in tmux. Use it for dev servers, watchers, and any command that needs to persist.

## Commands

```bash
omux run '<command>'              # Start command (idempotent)
omux run -k '<command>'           # Kill first, then start fresh
omux run -a '<command>'           # Start and attach (read-only)
omux run -k -a '<command>'        # Restart and attach
omux list                         # List sessions for current project
omux list --global                # List all sessions globally
omux read '<command>'             # Read last 50 lines of output
omux read '<command>' -n 100      # Read last N lines
omux logs '<command>'             # List log files for a command
omux send '<command>' '<input>'   # Send input to session
omux kill '<command>'             # Kill a session
omux killall                      # Kill all project sessions
```

**Commands must be quoted** - this handles paths, pipes, and special characters correctly.

## Key Behaviors

- **Idempotent** - `run` is safe to call repeatedly. It no-ops if already running, respawns if dead.
- **Project-scoped** - sessions are tied to the current directory. `list` only shows sessions for this project.
- **Visible failures** - dead processes show exit status. Check with `read` to see what happened.

## Common Patterns

### Start a dev server

```bash
omux run 'bun run dev'
```

### Check if it's running and healthy

```bash
omux read 'bun run dev' -n 20
```

### Restart a process from scratch

```bash
omux run -k 'bun run dev'  # Kill and start fresh
```

### Send input to interactive process

```bash
omux send 'bun run dev' 'r'  # e.g., trigger Vite rebuild
```

### Clean up when done

```bash
omux kill 'bun run dev'  # Kill specific session
omux killall             # Kill all sessions for this project
```

## Session Naming

Sessions are named `omux-{project}-{command-slug}`:

- `{project}` = current directory name (dots/colons become underscores)
- `{command-slug}` = command with spaces as dashes (dots/colons become underscores)

Example: `omux run 'bun run dev'` in `/code/myapp` → `omux-myapp-bun-run-dev`

# AGENTS.md - Coding Agent Guidelines for omux

> **Purpose**: This file provides technical implementation guidelines for coding agents working on the omux codebase.
> **For system prompts**: See [INSTRUCTIONS.md](INSTRUCTIONS.md) for concise instructions to include in agent system prompts.
> **Maintenance**: Keep this file synchronized with any architectural, style, or command changes.

## Project Overview

omux is a tmux wrapper for agent-developer collaboration. It provides persistent process management where both AI agents and developers can observe and control long-running commands.

Key concept: Sessions are named after the command they run, making them idempotent and predictable.

## Build & Run Commands

```bash
# Install dependencies
bun install

# Type check
bunx tsc --noEmit

# Run CLI directly
bun run cli.ts run 'bun run dev'
bun run cli.ts run -k -a 'bun run dev'
bun run cli.ts list
bun run cli.ts read 'bun run dev'
bun run cli.ts attach 'bun run dev'
bun run cli.ts logs 'bun run dev'

# Link globally for development
bun link

# After linking, use directly
omux run 'bun run dev'
omux run -k -a 'bun run dev'
omux list
omux list --global
omux read 'bun run dev' -n 100
omux attach 'bun run dev'
omux logs 'bun run dev'
omux send 'bun run dev' 'r'
omux kill 'bun run dev'
omux killall
omux killall --global
```

**Important**: Commands must be passed as a single quoted argument. This prevents issues with paths, pipes, and special characters.

### Tests

```bash
# Run all tests
bun test

# Run specific test file
bun test cli.test.ts
```

Tests use a dedicated tmux socket (`omux-test`) and temp directories to avoid interfering with real omux sessions.

## Code Style Guidelines

### TypeScript Configuration

The project uses strict TypeScript with these key settings:

- `strict: true` - Full type safety
- `noUncheckedIndexedAccess: true` - Array/object access returns `T | undefined`
- `noFallthroughCasesInSwitch: true` - Require break/return in switch cases
- `verbatimModuleSyntax: true` - Use `import type` for type-only imports

### Formatting

- Use tabs for indentation
- No semicolons (rely on ASI)
- Use template literals over string concatenation
- kebab-case for filenames

### Imports

```typescript
// Node.js built-ins
import { basename } from 'path'

// No explicit return types unless necessary
function getProjectName() {
  return basename(process.cwd())
}

// Use import type for type-only imports
import type { SomeType } from './types'
```

### Functions

- Prefer pure functions
- Maximum 2 arguments; use objects for more:

  ```typescript
  // Good
  function run(args: string[]) {}
  function configure(ctx: Context, opts: Options) {}

  // Avoid
  function setup(a: string, b: number, c: boolean, d: string) {}
  ```

- Return early to reduce nesting
- No explicit return types (infer them)

### Error Handling

- Use `process.exit(1)` for CLI errors with user-facing messages
- Use `.nothrow()` with Bun shell for commands that may fail
- Don't catch errors unless you can handle them meaningfully
- Let errors crash - then fix the root cause

```typescript
// Good: nothrow for expected failures
const result = await Bun.$`tmux has-session -t ${session}`.quiet().nothrow()
if (result.exitCode !== 0) return []

// Good: exit with message for user errors
if (args.length === 0) {
    console.error("Usage: omux run <command>")
    process.exit(1)
}

// Avoid: empty catch blocks
try { ... } catch (e) { } // Never do this
```

### Bun Shell Usage

Use Bun's shell API for subprocess commands:

```typescript
// Quiet mode (suppress stdout/stderr in parent)
await Bun.$`command`.quiet()

// Allow non-zero exit codes
await Bun.$`command`.nothrow()

// Combined
const result = await Bun.$`command`.quiet().nothrow()
if (result.exitCode === 0) {
  console.log(result.stdout.toString())
}

// With interpolation (automatically escaped)
await Bun.$`tmux new-session -d -s ${sessionName} -c ${cwd} ${command}`
```

### Control Flow

- Use `for...of` over `.forEach()` and indexed loops
- Use optional chaining (`?.`) and nullish coalescing (`??`)
- Handle the `undefined` case from indexed access

```typescript
// Good: for...of (skipped if empty)
for (const session of sessions) {
    console.log(session)
}

// Good: handle undefined from noUncheckedIndexedAccess
const sessionName = line.split(":")[0]
if (sessionName && sessions.includes(sessionName)) {
    console.log(line)
}

// Avoid
sessions.forEach((s, i) => { ... })
for (let i = 0; i < sessions.length; i++) { ... }
```

### Type Safety

- Prefer `unknown` over `any` when type is genuinely unknown
- Never use `as any`, `@ts-ignore`, or `@ts-expect-error`
- Let TypeScript infer types; only annotate when necessary

```typescript
// Good: inferred types
function getSessionName(command: string) {
  const project = getProjectName()
  const slug = command.replace(/ /g, '-')
  return `omux-${project}-${slug}`
}

// Avoid: unnecessary annotations
function getSessionName(command: string): string {
  const project: string = getProjectName()
  // ...
}
```

## Architecture Notes

### Session Naming

Pattern: `omux-{project-slug}-{command-slug}`

- `{project-slug}` = current directory basename with `.` and `:` replaced by `_`
- `{command-slug}` = command with spaces → dashes, `.` and `:` → `_`

Example: `omux run 'bun run dev'` in `/code/myapp` → `omux-myapp-bun-run-dev`
Example: `omux run 'node app.js'` in `/tmp/tmp.abc123` → `omux-tmp_abc123-node-app_js`

Note: tmux silently mangles certain characters in session names, so we normalize them ourselves for predictability.

### Design Principles

1. **Isolated tmux server** - Uses dedicated socket (`-L omux`) to avoid conflicts
2. **Command = session name** - Idempotent, predictable
3. **Visible failures** - `remain-on-exit` keeps dead panes visible with exit status
4. **Respawn on re-run** - `run` respawns dead processes, no-ops live ones
5. **Project-scoped** - Sessions filtered by current directory

### File Structure

```
omux/
├── cli.ts              # Main CLI entry point (shebang, all commands)
├── cli.test.ts         # Unit and integration tests
├── package.json        # bin config points to cli.ts
├── tsconfig.json       # Strict TypeScript config
├── AGENTS.md           # This file - implementation guidelines
└── INSTRUCTIONS.md     # Concise system prompt for agents using omux

# Generated at runtime:
~/.cache/omux/tmux.conf                  # tmux config (remain-on-exit on)
~/.local/share/omux/logs/{project}/*.log # per-session log files (ANSI stripped)
```

## Common Patterns

### tmux Commands

All tmux commands use the dedicated socket and config:

```typescript
// Pattern for all tmux calls
await Bun.$`tmux -L ${SOCKET} -f ${CONFIG_FILE} <command>`.quiet().nothrow()
```

### Checking Session/Pane State

```typescript
async function sessionExists(session: string) {
  const result = await Bun.$`tmux -L ${SOCKET} -f ${CONFIG_FILE} has-session -t ${session}`
    .quiet()
    .nothrow()
  return result.exitCode === 0
}

async function isPaneDead(session: string) {
  const result =
    await Bun.$`tmux -L ${SOCKET} -f ${CONFIG_FILE} list-panes -t ${session} -F '#{pane_dead}'`
      .quiet()
      .nothrow()
  return result.stdout.toString().trim() === '1'
}
```

### Listing Project Sessions

```typescript
async function listProjectSessions() {
  const prefix = `omux-${getProjectName()}-`
  const result = await Bun.$`tmux -L ${SOCKET} -f ${CONFIG_FILE} list-sessions -F '#{session_name}'`
    .quiet()
    .nothrow()

  if (result.exitCode !== 0) return []

  return result.stdout
    .toString()
    .trim()
    .split('\n')
    .filter((s) => s.startsWith(prefix))
}
```

## Dependencies

- **Runtime**: Bun
- **External**: tmux (must be installed on system)
- **Dev**: @types/bun, typescript

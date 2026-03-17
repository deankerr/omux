#!/usr/bin/env bun

import { basename } from 'path'
import { homedir } from 'os'

export type OmuxConfig = {
  socket: string
  cacheDir: string
  logDir: string
  cwd: string
}

export function getConfig(overrides: Partial<OmuxConfig> = {}): OmuxConfig {
  const cacheDir = overrides.cacheDir ?? process.env.OMUX_CACHE_DIR ?? `${homedir()}/.cache/omux`
  return {
    socket: overrides.socket ?? process.env.OMUX_SOCKET ?? 'omux',
    cacheDir,
    logDir: overrides.logDir ?? process.env.OMUX_LOG_DIR ?? `${homedir()}/.local/share/omux/logs`,
    cwd: overrides.cwd ?? process.env.OMUX_CWD ?? process.cwd(),
  }
}

function getConfigFile(config: OmuxConfig) {
  return `${config.cacheDir}/tmux.conf`
}

const USAGE = `omux - Agent-Developer tmux Collaboration

Usage:
  omux run '<command>'              Start command in tmux session (idempotent)
  omux run -k '<command>'           Kill existing session first, then start fresh
  omux run -a '<command>'           Start and attach to session (read-only)
  omux run -k -a '<command>'        Restart and attach
  omux list                         List all omux sessions for current project
  omux list --global                    List all omux sessions globally
  omux read '<command>'             Read output from session (last 50 lines)
  omux read '<command>' -n N        Read last N lines
  omux attach '<command>'           Attach to session and stream output (read-only)
  omux logs '<command>'             List log files for a command
  omux send '<command>' '<input>'   Send input to session
  omux kill '<command>'             Kill a session
  omux killall                      Kill all omux sessions for current project
  omux killall --global                Kill all omux sessions globally

Examples:
  omux run 'bun run dev'
  omux run -k -a 'bun run dev'
  omux run 'docker compose up'
  omux read 'bun run dev'
  omux read 'bun run dev' -n 100
  omux attach 'bun run dev'
  omux logs 'bun run dev'
  omux send 'bun run dev' 'r'
  omux kill 'bun run dev'
`

export function getProjectName(config: OmuxConfig) {
  return basename(config.cwd)
}

export function getProjectSlug(config: OmuxConfig) {
  return getProjectName(config).replace(/[.:]/g, '_')
}

export function getCommandSlug(command: string) {
  return command.replace(/ /g, '-').replace(/[.:]/g, '_')
}

export function getSessionName(config: OmuxConfig, command: string) {
  const project = getProjectSlug(config)
  const slug = getCommandSlug(command)
  return `omux-${project}-${slug}`
}

function getLogPath(config: OmuxConfig, command: string) {
  const project = getProjectName(config)
  const slug = getCommandSlug(command)
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  return `${config.logDir}/${project}/${slug}-${timestamp}.log`
}

async function ensureConfig(config: OmuxConfig) {
  const configFile = getConfigFile(config)
  const configExists = await Bun.file(configFile).exists()
  if (configExists) return

  await Bun.$`mkdir -p ${config.cacheDir}`
  await Bun.write(
    configFile,
    `# omux tmux configuration
set-option -g remain-on-exit on
set-hook -g pane-died 'run-shell "echo \\"[omux] Exited status=#{pane_dead_status} signal=#{pane_dead_signal} time=#{pane_dead_time}\\" >> \\"#{@omux-log}\\""'
`,
  )
}

async function sessionExists(config: OmuxConfig, session: string) {
  const configFile = getConfigFile(config)
  const result = await Bun.$`tmux -L ${config.socket} -f ${configFile} has-session -t ${session}`
    .quiet()
    .nothrow()
  return result.exitCode === 0
}

async function isPaneDead(config: OmuxConfig, session: string) {
  const configFile = getConfigFile(config)
  const result =
    await Bun.$`tmux -L ${config.socket} -f ${configFile} list-panes -t ${session} -F '#{pane_dead}'`
      .quiet()
      .nothrow()
  return result.stdout.toString().trim() === '1'
}

async function listProjectSessions(config: OmuxConfig) {
  const configFile = getConfigFile(config)
  const prefix = `omux-${getProjectSlug(config)}-`
  const result =
    await Bun.$`tmux -L ${config.socket} -f ${configFile} list-sessions -F '#{session_name}'`
      .quiet()
      .nothrow()

  if (result.exitCode !== 0) return []

  return result.stdout
    .toString()
    .trim()
    .split('\n')
    .filter((s) => s.startsWith(prefix))
}

async function showAvailableSessions(config: OmuxConfig) {
  const sessions = await listProjectSessions(config)
  if (sessions.length === 0) {
    console.log('\nNo active sessions for this project.')
    return
  }

  const prefix = `omux-${getProjectSlug(config)}-`

  console.log('\nAvailable sessions:')
  for (const session of sessions) {
    const command = session.slice(prefix.length).replace(/-/g, ' ')
    console.log(`  ${command}`)
  }
}

async function showSessionList(config: OmuxConfig) {
  const sessions = await listProjectSessions(config)
  if (sessions.length === 0) return

  const prefix = `omux-${getProjectSlug(config)}-`
  console.log('\nSessions:')
  for (const session of sessions) {
    const command = session.slice(prefix.length).replace(/-/g, ' ')
    console.log(`  ${command}`)
  }
}

async function attachSession(config: OmuxConfig, session: string) {
  const configFile = getConfigFile(config)
  await Bun.$`tmux -L ${config.socket} -f ${configFile} attach-session -t ${session} -r`.nothrow()
}

function parseRunFlags(args: string[]) {
  let killFirst = false
  let attach = false
  const rest: string[] = []

  for (const arg of args) {
    if (arg === '-k') killFirst = true
    else if (arg === '-a') attach = true
    else rest.push(arg)
  }

  return { killFirst, attach, rest }
}

async function run(config: OmuxConfig, args: string[]) {
  const { killFirst, attach: shouldAttach, rest } = parseRunFlags(args)

  if (rest.length !== 1) {
    console.error("Usage: omux run [-k] [-a] '<command>'")
    console.error('Command must be a single quoted argument')
    process.exit(1)
  }

  const configFile = getConfigFile(config)
  const command = rest[0]!
  const session = getSessionName(config, command)
  const cwd = config.cwd
  await ensureConfig(config)

  // Kill existing session if -k flag
  if (killFirst && (await sessionExists(config, session))) {
    await Bun.$`tmux -L ${config.socket} -f ${configFile} kill-session -t ${session}`
    console.log(`Killed: ${session}`)
  }

  // Check if already running
  const exists = await sessionExists(config, session)
  if (exists && !(await isPaneDead(config, session))) {
    console.log(`Already running: ${session}`)
    await showSessionList(config)
    if (shouldAttach) await attachSession(config, session)
    return
  }

  // Ensure session exists with a live pane
  if (!exists) {
    await Bun.$`tmux -L ${config.socket} -f ${configFile} new-session -d -s ${session} -c ${cwd}`
  } else {
    // Respawn dead pane with shell so we can set up pipe-pane
    await Bun.$`tmux -L ${config.socket} -f ${configFile} respawn-pane -t ${session} -c ${cwd}`
  }

  // Set up logging before running command to capture all output
  const logFile = getLogPath(config, command)
  const logDir = logFile.substring(0, logFile.lastIndexOf('/'))
  await Bun.$`mkdir -p ${logDir}`
  await Bun.$`tmux -L ${config.socket} -f ${configFile} set-option -t ${session} @omux-log ${logFile}`
  // Strip ANSI escape codes and carriage returns from log output
  await Bun.$`tmux -L ${config.socket} -f ${configFile} pipe-pane -t ${session} -O "perl -pe 'BEGIN{$|=1} s/\\e\\[[\\d;?]*[a-zA-Z]//g; s/\\r//g' >> '${logFile}'"`

  // Now run the actual command
  await Bun.$`tmux -L ${config.socket} -f ${configFile} respawn-pane -t ${session} -k -c ${cwd} ${command}`
  console.log(`${exists ? 'Respawned' : 'Started'}: ${session}`)
  await showSessionList(config)

  // Attach if -a flag
  if (shouldAttach) await attachSession(config, session)
}

async function listAllSessions(config: OmuxConfig) {
  const configFile = getConfigFile(config)
  const result = await Bun.$`tmux -L ${config.socket} -f ${configFile} list-sessions`
    .quiet()
    .nothrow()

  if (result.exitCode !== 0) return []

  return result.stdout
    .toString()
    .trim()
    .split('\n')
    .filter((line) => line.split(':')[0]?.startsWith('omux-'))
}

async function list(config: OmuxConfig, args: string[]) {
  const all = args.includes('--global')
  const configFile = getConfigFile(config)

  if (all) {
    // List all omux sessions globally
    const lines = await listAllSessions(config)

    if (lines.length === 0) {
      console.log('No sessions')
      return
    }

    // Group by project
    const groups = new Map<string, string[]>()
    for (const line of lines) {
      const sessionName = line.split(':')[0]!
      // Extract project from session name: omux-{project}-{command}
      const withoutPrefix = sessionName.slice('omux-'.length)
      const dashIndex = withoutPrefix.indexOf('-')
      const project = dashIndex === -1 ? withoutPrefix : withoutPrefix.slice(0, dashIndex)
      if (!groups.has(project)) groups.set(project, [])
      groups.get(project)!.push(line)
    }

    for (const [project, lines] of groups) {
      console.log(`\n${project}:`)
      for (const line of lines) {
        console.log(`  ${line}`)
      }
    }
    return
  }

  // List sessions for current project only
  const sessions = await listProjectSessions(config)

  if (sessions.length === 0) {
    console.log('No sessions')
    return
  }

  const result = await Bun.$`tmux -L ${config.socket} -f ${configFile} list-sessions`
    .quiet()
    .nothrow()
  const lines = result.stdout.toString().trim().split('\n')

  for (const line of lines) {
    const sessionName = line.split(':')[0]
    if (sessionName && sessions.includes(sessionName)) {
      console.log(line)
    }
  }
}

async function read(config: OmuxConfig, args: string[]) {
  // Parse -n flag for line count
  let lines = 50
  const nIndex = args.indexOf('-n')
  const nValue = args[nIndex + 1]
  if (nIndex !== -1 && nValue) {
    lines = parseInt(nValue, 10)
    args.splice(nIndex, 2)
  }

  if (args.length !== 1) {
    console.error("Usage: omux read '<command>' [-n lines]")
    console.error('Command must be a single quoted argument')
    process.exit(1)
  }

  const configFile = getConfigFile(config)
  const command = args[0]!
  const session = getSessionName(config, command)

  if (!(await sessionExists(config, session))) {
    console.error(`No session: ${session}`)
    await showAvailableSessions(config)
    process.exit(1)
  }

  const result =
    await Bun.$`tmux -L ${config.socket} -f ${configFile} capture-pane -t ${session} -p -S -${lines}`.quiet()
  console.log(result.stdout.toString())
}

async function kill(config: OmuxConfig, args: string[]) {
  if (args.length !== 1) {
    console.error("Usage: omux kill '<command>'")
    console.error('Command must be a single quoted argument')
    process.exit(1)
  }

  const configFile = getConfigFile(config)
  const command = args[0]!
  const session = getSessionName(config, command)

  if (await sessionExists(config, session)) {
    await Bun.$`tmux -L ${config.socket} -f ${configFile} kill-session -t ${session}`
    console.log(`Killed: ${session}`)
    await showSessionList(config)
  } else {
    console.error(`No session: ${session}`)
    await showAvailableSessions(config)
    process.exit(1)
  }
}

async function send(config: OmuxConfig, args: string[]) {
  if (args.length !== 2) {
    console.error("Usage: omux send '<command>' '<input>'")
    console.error('Both arguments must be quoted')
    process.exit(1)
  }

  const configFile = getConfigFile(config)
  const command = args[0]!
  const input = args[1]!
  const session = getSessionName(config, command)

  if (!(await sessionExists(config, session))) {
    console.error(`No session: ${session}`)
    await showAvailableSessions(config)
    process.exit(1)
  }

  await Bun.$`tmux -L ${config.socket} -f ${configFile} send-keys -t ${session} ${input} Enter`
}

async function killall(config: OmuxConfig, args: string[]) {
  const all = args.includes('--global')
  const configFile = getConfigFile(config)

  if (all) {
    // Kill all omux sessions globally
    const lines = await listAllSessions(config)

    if (lines.length === 0) {
      console.log('No sessions')
      return
    }

    for (const line of lines) {
      const session = line.split(':')[0]!
      await Bun.$`tmux -L ${config.socket} -f ${configFile} kill-session -t ${session}`
      console.log(`Killed: ${session}`)
    }
    return
  }

  // Kill sessions for current project only
  const sessions = await listProjectSessions(config)

  if (sessions.length === 0) {
    const project = getProjectName(config)
    console.log(`No sessions for ${project}`)
    return
  }

  for (const session of sessions) {
    await Bun.$`tmux -L ${config.socket} -f ${configFile} kill-session -t ${session}`
    console.log(`Killed: ${session}`)
  }

  await showSessionList(config)
}

async function attach(config: OmuxConfig, args: string[]) {
  if (args.length !== 1) {
    console.error("Usage: omux attach '<command>'")
    console.error('Command must be a single quoted argument')
    process.exit(1)
  }

  const command = args[0]!
  const session = getSessionName(config, command)

  if (!(await sessionExists(config, session))) {
    console.error(`No session: ${session}`)
    await showAvailableSessions(config)
    process.exit(1)
  }

  await attachSession(config, session)
}

async function logs(config: OmuxConfig, args: string[]) {
  if (args.length !== 1) {
    console.error("Usage: omux logs '<command>'")
    console.error('Command must be a single quoted argument')
    process.exit(1)
  }

  const command = args[0]!
  const project = getProjectName(config)
  const slug = getCommandSlug(command)
  const pattern = `${config.logDir}/${project}/${slug}-*.log`

  const glob = new Bun.Glob(pattern)
  const files = await Array.fromAsync(glob.scan({ absolute: true }))

  if (files.length === 0) {
    console.log('No logs found')
    return
  }

  files.sort()
  for (const file of files) {
    console.log(file)
  }
}

async function main() {
  const config = getConfig()
  const args = process.argv.slice(2)
  const subcommand = args[0]
  const rest = args.slice(1)

  switch (subcommand) {
    case 'run':
      await run(config, rest)
      break
    case 'list':
      await list(config, rest)
      break
    case 'read':
      await read(config, rest)
      break
    case 'attach':
      await attach(config, rest)
      break
    case 'send':
      await send(config, rest)
      break
    case 'kill':
      await kill(config, rest)
      break
    case 'killall':
      await killall(config, rest)
      break
    case 'logs':
      await logs(config, rest)
      break
    case undefined:
    case '-h':
    case '--help':
      console.log(USAGE)
      break
    default:
      console.error(`Unknown command: ${subcommand}`)
      console.log(USAGE)
      process.exit(1)
  }
}

// Only run main when executed directly, not when imported
if (import.meta.main) {
  main()
}

#!/usr/bin/env bun

import { basename } from 'path'
import { homedir } from 'os'

const SOCKET = "omux"
const CACHE_DIR = `${homedir()}/.cache/omux`
const CONFIG_FILE = `${CACHE_DIR}/tmux.conf`
const LOG_DIR = `${homedir()}/.local/share/omux/logs`

const USAGE = `omux - Agent-Developer tmux Collaboration

Usage:
  omux run '<command>'              Start command in tmux session (idempotent)
  omux list                         List all omux sessions for current project
  omux read '<command>'             Read output from session (last 50 lines)
  omux read '<command>' -n N        Read last N lines
  omux logs '<command>'             List log files for a command
  omux send '<command>' '<input>'   Send input to session
  omux kill '<command>'             Kill a session
  omux killall                      Kill all omux sessions for current project

Examples:
  omux run 'bun run dev'
  omux run 'docker compose up'
  omux read 'bun run dev'
  omux read 'bun run dev' -n 100
  omux logs 'bun run dev'
  omux send 'bun run dev' 'r'
  omux kill 'bun run dev'
`

function getProjectName() {
  return basename(process.cwd())
}

function getCommandSlug(command: string) {
  return command.replace(/ /g, "-").replace(/[.:]/g, "_")
}

function getSessionName(command: string) {
  const project = getProjectName()
  const slug = getCommandSlug(command)
  return `omux-${project}-${slug}`
}

function getLogPath(command: string) {
  const project = getProjectName()
  const slug = getCommandSlug(command)
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-")
  return `${LOG_DIR}/${project}/${slug}-${timestamp}.log`
}

async function ensureConfig() {
  const configExists = await Bun.file(CONFIG_FILE).exists()
  if (configExists) return

  await Bun.$`mkdir -p ${CACHE_DIR}`
  await Bun.write(
    CONFIG_FILE,
    `# omux tmux configuration
set-option -g remain-on-exit on
set-hook -g pane-died 'run-shell "echo \\"[omux] Exited status=#{pane_dead_status} signal=#{pane_dead_signal} time=#{pane_dead_time}\\" >> \\"#{@omux-log}\\""'
`,
  )
}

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

async function listProjectSessions() {
  const project = getProjectName()
  const prefix = `omux-${project}-`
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

async function showAvailableSessions() {
  const sessions = await listProjectSessions()
  if (sessions.length === 0) {
    console.log('\nNo active sessions for this project.')
    return
  }

  const project = getProjectName()
  const prefix = `omux-${project}-`

  console.log('\nAvailable sessions:')
  for (const session of sessions) {
    const command = session.slice(prefix.length).replace(/-/g, ' ')
    console.log(`  ${command}`)
  }
}

async function run(args: string[]) {
  if (args.length !== 1) {
    console.error("Usage: omux run '<command>'")
    console.error("Command must be a single quoted argument")
    process.exit(1)
  }

  const command = args[0]!
  const session = getSessionName(command)
  const cwd = process.cwd()
  await ensureConfig()

  // Check if already running
  const exists = await sessionExists(session)
  if (exists && !(await isPaneDead(session))) {
    console.log(`Already running: ${session}`)
    return
  }

  // Ensure session exists with a live pane
  if (!exists) {
    await Bun.$`tmux -L ${SOCKET} -f ${CONFIG_FILE} new-session -d -s ${session} -c ${cwd}`
  } else {
    // Respawn dead pane with shell so we can set up pipe-pane
    await Bun.$`tmux -L ${SOCKET} -f ${CONFIG_FILE} respawn-pane -t ${session} -c ${cwd}`
  }

  // Set up logging before running command to capture all output
  const logFile = getLogPath(command)
  const logDir = logFile.substring(0, logFile.lastIndexOf("/"))
  await Bun.$`mkdir -p ${logDir}`
  await Bun.$`tmux -L ${SOCKET} -f ${CONFIG_FILE} set-option -t ${session} @omux-log ${logFile}`
  await Bun.$`tmux -L ${SOCKET} -f ${CONFIG_FILE} pipe-pane -t ${session} -O "cat >> '${logFile}'"`

  // Now run the actual command
  await Bun.$`tmux -L ${SOCKET} -f ${CONFIG_FILE} respawn-pane -t ${session} -k -c ${cwd} ${command}`
  console.log(`${exists ? "Respawned" : "Started"}: ${session}`)
}

async function list() {
  const sessions = await listProjectSessions()

  if (sessions.length === 0) {
    console.log('No sessions')
    return
  }

  // Get detailed info for each session
  const result = await Bun.$`tmux -L ${SOCKET} -f ${CONFIG_FILE} list-sessions`.quiet().nothrow()
  const lines = result.stdout.toString().trim().split('\n')

  for (const line of lines) {
    const sessionName = line.split(':')[0]
    if (sessionName && sessions.includes(sessionName)) {
      console.log(line)
    }
  }
}

async function read(args: string[]) {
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

  const command = args[0]!
  const session = getSessionName(command)

  if (!(await sessionExists(session))) {
    console.error(`No session: ${session}`)
    await showAvailableSessions()
    process.exit(1)
  }

  const result =
    await Bun.$`tmux -L ${SOCKET} -f ${CONFIG_FILE} capture-pane -t ${session} -p -S -${lines}`.quiet()
  console.log(result.stdout.toString())
}

async function kill(args: string[]) {
  if (args.length !== 1) {
    console.error("Usage: omux kill '<command>'")
    console.error('Command must be a single quoted argument')
    process.exit(1)
  }

  const command = args[0]!
  const session = getSessionName(command)

  if (await sessionExists(session)) {
    await Bun.$`tmux -L ${SOCKET} -f ${CONFIG_FILE} kill-session -t ${session}`
    console.log(`Killed: ${session}`)
  } else {
    console.error(`No session: ${session}`)
    await showAvailableSessions()
    process.exit(1)
  }
}

async function send(args: string[]) {
  if (args.length !== 2) {
    console.error("Usage: omux send '<command>' '<input>'")
    console.error('Both arguments must be quoted')
    process.exit(1)
  }

  const command = args[0]!
  const input = args[1]!
  const session = getSessionName(command)

  if (!(await sessionExists(session))) {
    console.error(`No session: ${session}`)
    await showAvailableSessions()
    process.exit(1)
  }

  await Bun.$`tmux -L ${SOCKET} -f ${CONFIG_FILE} send-keys -t ${session} ${input} Enter`
}

async function killall() {
  const sessions = await listProjectSessions()

  if (sessions.length === 0) {
    const project = getProjectName()
    console.log(`No sessions for ${project}`)
    return
  }

  for (const session of sessions) {
    await Bun.$`tmux -L ${SOCKET} -f ${CONFIG_FILE} kill-session -t ${session}`
    console.log(`Killed: ${session}`)
  }
}

async function logs(args: string[]) {
  if (args.length !== 1) {
    console.error("Usage: omux logs '<command>'")
    console.error("Command must be a single quoted argument")
    process.exit(1)
  }

  const command = args[0]!
  const project = getProjectName()
  const slug = getCommandSlug(command)
  const pattern = `${LOG_DIR}/${project}/${slug}-*.log`

  const glob = new Bun.Glob(pattern)
  const files = await Array.fromAsync(glob.scan({ absolute: true }))

  if (files.length === 0) {
    console.log("No logs found")
    return
  }

  files.sort()
  for (const file of files) {
    console.log(file)
  }
}

async function main() {
  const args = process.argv.slice(2)
  const subcommand = args[0]
  const rest = args.slice(1)

  switch (subcommand) {
    case 'run':
      await run(rest)
      break
    case 'list':
      await list()
      break
    case 'read':
      await read(rest)
      break
    case 'send':
      await send(rest)
      break
    case 'kill':
      await kill(rest)
      break
    case 'killall':
      await killall()
      break
    case 'logs':
      await logs(rest)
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

main()

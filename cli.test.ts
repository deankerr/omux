import { test, expect, beforeAll, afterAll, describe } from "bun:test"
import { $ } from "bun"
import { getConfig, getProjectName, getProjectSlug, getCommandSlug, getSessionName } from "./cli"

// --- Unit tests for session naming ---

describe("getProjectName", () => {
	test("returns basename of cwd", () => {
		const config = getConfig({ cwd: "/foo/bar/my-project" })
		expect(getProjectName(config)).toBe("my-project")
	})
})

describe("getProjectSlug", () => {
	test("returns basename as-is when clean", () => {
		const config = getConfig({ cwd: "/foo/bar/myproject" })
		expect(getProjectSlug(config)).toBe("myproject")
	})

	test("replaces dots with underscores", () => {
		const config = getConfig({ cwd: "/foo/bar/my.project" })
		expect(getProjectSlug(config)).toBe("my_project")
	})

	test("replaces colons with underscores", () => {
		const config = getConfig({ cwd: "/foo/bar/my:project" })
		expect(getProjectSlug(config)).toBe("my_project")
	})
})

describe("getCommandSlug", () => {
	test("replaces spaces with dashes", () => {
		expect(getCommandSlug("bun run dev")).toBe("bun-run-dev")
	})

	test("replaces dots with underscores", () => {
		expect(getCommandSlug("node server.js")).toBe("node-server_js")
	})

	test("replaces colons with underscores", () => {
		expect(getCommandSlug("npm run build:prod")).toBe("npm-run-build_prod")
	})

	test("handles complex commands", () => {
		expect(getCommandSlug("docker compose up")).toBe("docker-compose-up")
	})
})

describe("getSessionName", () => {
	test("combines project and command into session name", () => {
		const config = getConfig({ cwd: "/code/myapp" })
		expect(getSessionName(config, "bun run dev")).toBe("omux-myapp-bun-run-dev")
	})

	test("normalizes project with dots", () => {
		const config = getConfig({ cwd: "/tmp/tmp.abc123" })
		expect(getSessionName(config, "echo hello")).toBe("omux-tmp_abc123-echo-hello")
	})

	test("normalizes command with special chars", () => {
		const config = getConfig({ cwd: "/code/app" })
		expect(getSessionName(config, "node app.js:dev")).toBe("omux-app-node-app_js_dev")
	})
})

// --- Integration tests ---

const TEST_SOCKET = "omux-test"
let TEST_DIR: string

beforeAll(async () => {
	TEST_DIR = (await $`mktemp -d`.text()).trim()
})

afterAll(async () => {
	// Kill the test tmux server entirely
	await $`tmux -L ${TEST_SOCKET} kill-server`.nothrow()
	// Clean up temp dir
	await $`rm -rf ${TEST_DIR}`.nothrow()
})

function omux(args: string) {
	return $`bun run cli.ts ${{ raw: args }}`.env({
		...process.env,
		OMUX_SOCKET: TEST_SOCKET,
		OMUX_CACHE_DIR: `${TEST_DIR}/cache`,
		OMUX_LOG_DIR: `${TEST_DIR}/logs`,
		OMUX_CWD: TEST_DIR,
	})
}

test("run starts a session and read captures output", async () => {
	await omux("run 'echo hello'")
	await Bun.sleep(100)

	const output = await omux("read 'echo hello'").text()
	expect(output).toContain("hello")
})

test("list shows running sessions", async () => {
	await omux("run 'sleep 10'")

	const output = await omux("list").text()
	expect(output).toContain("sleep-10")

	await omux("kill 'sleep 10'")
})

test("run is idempotent - second call does not restart", async () => {
	await omux("run 'sleep 10'")
	await Bun.sleep(100)

	const second = await omux("run 'sleep 10'").text()
	expect(second).toContain("Already running")

	await omux("kill 'sleep 10'")
})

test("kill terminates a session", async () => {
	await omux("run 'sleep 10'")
	await omux("kill 'sleep 10'")

	const list = await omux("list").text()
	expect(list).not.toContain("sleep-10")
})

test("killall terminates all project sessions", async () => {
	await omux("run 'sleep 11'")
	await omux("run 'sleep 12'")
	await omux("killall")

	const list = await omux("list").text()
	expect(list).toContain("No sessions")
})

test("run -k kills and restarts a session", async () => {
	await omux("run 'sleep 20'")
	await Bun.sleep(100)

	const output = await omux("run -k 'sleep 20'").text()
	expect(output).toContain("Killed")
	expect(output).toContain("Started")

	await omux("kill 'sleep 20'")
})

test("run -k works when no session exists", async () => {
	const output = await omux("run -k 'sleep 21'").text()
	expect(output).toContain("Started")
	expect(output).not.toContain("Killed")

	await omux("kill 'sleep 21'")
})

test("run shows session list after starting", async () => {
	const output = await omux("run 'sleep 22'").text()
	expect(output).toContain("Sessions:")
	expect(output).toContain("sleep 22")

	await omux("kill 'sleep 22'")
})

test("kill shows remaining sessions", async () => {
	await omux("run 'sleep 23'")
	await omux("run 'sleep 24'")

	const output = await omux("kill 'sleep 23'").text()
	expect(output).toContain("Killed")
	expect(output).toContain("Sessions:")
	expect(output).toContain("sleep 24")

	await omux("kill 'sleep 24'")
})

test("log files have ANSI codes stripped", async () => {
	const script = `${TEST_DIR}/ansi-test.sh`
	await Bun.write(script, '#!/bin/bash\nprintf "\\033[31mred\\033[0m\\n"\nprintf "\\033[1;32mbold green\\033[0m\\n"\nprintf "clean line\\n"\nsleep 3\n')
	await $`chmod +x ${script}`

	await omux(`run '${script}'`)
	await Bun.sleep(500)

	// Find the log file
	const glob = new Bun.Glob(`${TEST_DIR}/logs/**/*.log`)
	const logFiles = (await Array.fromAsync(glob.scan({ absolute: true }))).sort()
	const logContent = await Bun.file(logFiles.at(-1)!).text()

	// ANSI escape codes should be stripped
	expect(logContent).not.toMatch(/\x1b/)
	// Clean text should be preserved
	expect(logContent).toContain("red")
	expect(logContent).toContain("bold green")
	expect(logContent).toContain("clean line")

	await omux(`kill '${script}'`)
})

test("send delivers input to a session", async () => {
	await omux("run 'cat'")
	await Bun.sleep(100)

	await omux("send 'cat' 'hello from send'")
	await Bun.sleep(100)

	const output = await omux("read 'cat'").text()
	expect(output).toContain("hello from send")

	await omux("kill 'cat'")
})

/**
 * The built app in front of a fake PocketBase, shared by the smoke test (`scripts/test-fumee.ts`)
 * and the browser tests (`e2e/`). Importing this file starts nothing.
 *
 * PocketBase is replaced by a small local server that serves one record, built from the test
 * fixtures with the app's own parsers. The record is fresh and has its Mayhem data, so the app
 * does not go to the wiki; every champion's image is in the repository, so it does not go to
 * Data Dragon either. Nothing outside this machine is called.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { parseMayhemPage } from '../src/app/lib/mayhemParser'
import { parseChampionData } from '../src/app/lib/wikiParser'

export const ROOT = path.resolve(__dirname, '..')
export const TOKEN = 'smoke-test-token'
/** Patch of the fake record */
export const PATCH = 'V26.21'

const RECORD_PATH = '/api/collections/data/records/latestaramdata1'
const START_TIMEOUT_MS = 60_000

/** What a broken page shows instead of the champions (page.tsx answers 200 even then) */
export const ERROR_TEXTS = [
	'Something went wrong',
	'No Data Available',
	'PocketBase Cache Empty',
	'Application error',
	'Internal Server Error',
	'❌ Error',
]

const fixture = (name: string) => readFileSync(path.join(ROOT, 'tests/fixtures', name), 'utf8')

/** The record the app reads, as PocketBase returns it */
export function buildRecord() {
	const now = Date.now()
	return {
		id: 'latestaramdata1',
		collectionId: 'smoke',
		collectionName: 'data',
		created: new Date(now).toISOString(),
		updated: new Date(now).toISOString(),
		content: {
			data: parseChampionData(fixture('module-page.html')),
			patchVersion: PATCH,
			dataRevision: PATCH,
			timestamp: now,
			source: 'smoke-fixture',
			sourceUpdatedAt: new Date(now).toISOString(),
			mayhem: {
				...parseMayhemPage(fixture('mayhem-page.html')),
				source: 'smoke-fixture',
				sourceUpdatedAt: new Date(now).toISOString(),
				timestamp: now,
			},
		},
	}
}

export function buildExists(): boolean {
	return existsSync(path.join(ROOT, '.next/BUILD_ID'))
}

export interface FakePocketBase {
	server: Server
	url: string
	reads: number
	writes: number
	refused: number
}

/**
 * PocketBase as the app sees it: one record, readable with the token only.
 * With `down`, every request gets a 500, as when PocketBase is out of order.
 */
export async function startFakePocketBase({ down = false } = {}): Promise<FakePocketBase> {
	const body = JSON.stringify(buildRecord())
	const fake: FakePocketBase = { server: createServer(), url: '', reads: 0, writes: 0, refused: 0 }

	fake.server.on('request', (request, response) => {
		const json = (status: number, payload: string) => {
			response.writeHead(status, { 'content-type': 'application/json' })
			response.end(payload)
		}
		if (request.headers.authorization !== TOKEN) {
			fake.refused++
			return json(403, '{"status":403,"message":"Only superusers can perform this action.","data":{}}')
		}
		if (request.method === 'GET' && request.url === RECORD_PATH) {
			fake.reads++
			if (down) return json(500, '{"status":500,"message":"Something went wrong.","data":{}}')
			return json(200, body)
		}
		if (request.method !== 'GET') {
			// A refresh must not happen here: counted, then reported as a failure
			fake.writes++
			request.resume()
			return json(200, body)
		}
		return json(404, '{"status":404,"message":"The requested resource wasn\'t found.","data":{}}')
	})

	await new Promise<void>(resolve => fake.server.listen(0, '127.0.0.1', resolve))
	fake.url = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`
	return fake
}

/** A free port, asked from the system */
export async function freePort(): Promise<number> {
	const probe = createServer()
	await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
	const { port } = probe.address() as AddressInfo
	await new Promise(resolve => probe.close(resolve))
	return port
}

export interface App {
	process: ChildProcess
	url: string
	output: string[]
	exited: boolean
}

/** `next start`, like `pnpm run start` in production, with the fake PocketBase */
export function startApp(port: number, pocketbaseUrl: string): App {
	const child = spawn(
		process.execPath,
		[path.join(ROOT, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port), '-H', '127.0.0.1'],
		{
			cwd: ROOT,
			env: {
				PATH: process.env.PATH,
				HOME: process.env.HOME,
				NODE_ENV: 'production',
				NEXT_TELEMETRY_DISABLED: '1',
				POCKETBASE_URL: pocketbaseUrl,
				POCKETBASE_TOKEN: TOKEN,
			},
			stdio: ['ignore', 'pipe', 'pipe'],
		}
	)
	const app: App = { process: child, url: `http://127.0.0.1:${port}`, output: [], exited: false }
	const collect = (chunk: Buffer) => app.output.push(...chunk.toString().split('\n').filter(Boolean))
	child.stdout?.on('data', collect)
	child.stderr?.on('data', collect)
	child.on('exit', () => {
		app.exited = true
	})
	return app
}

export async function waitUntilUp(app: App): Promise<void> {
	const deadline = Date.now() + START_TIMEOUT_MS
	while (Date.now() < deadline) {
		if (app.exited) throw new Error('the app stopped while starting')
		try {
			const response = await fetch(`${app.url}/api/health`, { signal: AbortSignal.timeout(2000) })
			await response.arrayBuffer()
			return
		} catch {
			await new Promise(resolve => setTimeout(resolve, 250))
		}
	}
	throw new Error(`the app did not answer within ${START_TIMEOUT_MS / 1000} s`)
}

export async function stopApp(app: App): Promise<void> {
	if (app.exited) return
	const exited = new Promise(resolve => app.process.once('exit', resolve))
	app.process.kill('SIGTERM')
	const killer = setTimeout(() => app.process.kill('SIGKILL'), 5000)
	await exited
	clearTimeout(killer)
}

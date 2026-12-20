/**
 * Smoke test: starts the built app the way production does (`next start`) and checks that
 * the pages answer with the content a visitor expects.
 *
 * PocketBase is replaced by a small local server that serves one record, built from the test
 * fixtures with the app's own parsers. The record is fresh and has its Mayhem data, so the app
 * does not go to the wiki; every champion's image is in the repository, so it does not go to
 * Data Dragon either. Nothing outside this machine is called.
 *
 * Run after `pnpm build`: `pnpm test:smoke`. Exits with code 1 and lists what failed.
 * Not covered: what only happens in a browser (hydration, clicks), the real PocketBase, the wiki.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { parseMayhemPage } from '../src/app/lib/mayhemParser'
import { parseChampionData } from '../src/app/lib/wikiParser'

const ROOT = path.resolve(__dirname, '..')
const RECORD_PATH = '/api/collections/data/records/latestaramdata1'
const TOKEN = 'smoke-test-token'
const START_TIMEOUT_MS = 60_000

const fixture = (name: string) => readFileSync(path.join(ROOT, 'tests/fixtures', name), 'utf8')

/** The record the app reads, as PocketBase returns it */
function buildRecord() {
	const now = Date.now()
	return {
		id: 'latestaramdata1',
		collectionId: 'smoke',
		collectionName: 'data',
		created: new Date(now).toISOString(),
		updated: new Date(now).toISOString(),
		content: {
			data: parseChampionData(fixture('module-page.html')),
			patchVersion: 'V26.21',
			dataRevision: 'V26.21',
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

interface FakePocketBase {
	server: Server
	url: string
	reads: number
	writes: number
	refused: number
}

/** PocketBase as the app sees it: one record, readable with the token only */
async function startFakePocketBase(): Promise<FakePocketBase> {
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
async function freePort(): Promise<number> {
	const probe = createServer()
	await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
	const { port } = probe.address() as AddressInfo
	await new Promise(resolve => probe.close(resolve))
	return port
}

interface App {
	process: ChildProcess
	url: string
	output: string[]
	exited: boolean
}

/** `next start`, like `pnpm run start` in production, with the fake PocketBase */
function startApp(port: number, pocketbaseUrl: string): App {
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

async function waitUntilUp(app: App): Promise<void> {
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

async function stopApp(app: App): Promise<void> {
	if (app.exited) return
	const exited = new Promise(resolve => app.process.once('exit', resolve))
	app.process.kill('SIGTERM')
	const killer = setTimeout(() => app.process.kill('SIGKILL'), 5000)
	await exited
	clearTimeout(killer)
}

const failures: string[] = []
const passed: string[] = []

function check(name: string, ok: boolean, detail = ''): void {
	if (ok) passed.push(name)
	else failures.push(detail ? `${name} (${detail})` : name)
}

/** What a broken page shows instead of the champions (page.tsx answers 200 even then) */
const ERROR_TEXTS = [
	'Something went wrong',
	'No Data Available',
	'PocketBase Cache Empty',
	'Application error',
	'Internal Server Error',
	'❌ Error',
]

/** Lines of the app's output that tell of a server-side failure */
const ERROR_LOG = /⨯|\bError\b|\bfailed\b|\bFailed\b|\brejected\b|Unhandled|ECONNREFUSED/

async function get(app: App, pathname: string, init?: RequestInit) {
	const response = await fetch(`${app.url}${pathname}`, {
		redirect: 'manual',
		signal: AbortSignal.timeout(30_000),
		...init,
	})
	const text = await response.text()
	return { response, text }
}

async function checkHealth(app: App) {
	const { response, text } = await get(app, '/api/health')
	check('/api/health answers 200', response.status === 200, `status ${response.status}`)
	check('/api/health says ok', text.includes('"status":"ok"'), text.slice(0, 80))
}

async function checkHome(app: App) {
	const { response, text } = await get(app, '/')
	check('/ answers 200', response.status === 200, `status ${response.status}`)
	check('/ is an HTML page', (response.headers.get('content-type') ?? '').includes('text/html'))
	check('/ has the site title', text.includes('<title>ARAM Balance Checker</title>'))
	// Rendered markup only: the page also carries the data as text for the browser,
	// where every name appears even when no card is drawn
	for (const name of ['Aatrox', 'Annie', 'Wukong', 'Zyra']) {
		check(`/ shows the card of ${name}`, new RegExp(`<h3[^>]*>${name}</h3>`).test(text))
	}
	const cards = new Set(text.match(/url=%2Fimages%2Fchampions%2F[A-Za-z0-9]+_splash\.jpg/g) ?? [])
	check('/ shows at least 150 champion images', cards.size >= 150, `${cards.size} found`)
	check('/ shows the patch of the data', /Last patch : (?:<!-- -->)?V26\.21/.test(text))
	for (const error of ERROR_TEXTS) {
		check(`/ does not show "${error}"`, !text.includes(error))
	}

	const headers = response.headers
	check(
		'/ sends a Content-Security-Policy',
		(headers.get('content-security-policy') ?? '').includes("default-src 'self'")
	)
	check('/ sends X-Content-Type-Options: nosniff', headers.get('x-content-type-options') === 'nosniff')
	check('/ sends X-Frame-Options: DENY', headers.get('x-frame-options') === 'DENY')
	check('/ sends Strict-Transport-Security', (headers.get('strict-transport-security') ?? '').includes('max-age='))
	check('/ sends a Referrer-Policy', headers.has('referrer-policy'))
	check('/ does not send X-Powered-By', !headers.has('x-powered-by'))

	// The page is of no use without its scripts and styles: one of each must load
	const script = text.match(/\/_next\/static\/[^"']+\.js/)?.[0]
	const style = text.match(/\/_next\/static\/[^"']+\.css/)?.[0]
	check('/ links a script and a stylesheet', Boolean(script && style))
	for (const asset of [script, style]) {
		if (!asset) continue
		const { response: assetResponse } = await get(app, asset)
		check(`${asset.split('/').pop()} loads`, assetResponse.status === 200, `status ${assetResponse.status}`)
	}
}

async function checkChampionsApi(app: App) {
	const { response, text } = await get(app, '/api/champions')
	check('/api/champions answers 200', response.status === 200, `status ${response.status}`)
	check('/api/champions is open to the desktop client', response.headers.get('access-control-allow-origin') === '*')
	let body: { version?: number; mayhem?: { available?: boolean }; champions?: { apiName: string; name: string }[] } = {}
	try {
		body = JSON.parse(text)
	} catch {
		check('/api/champions returns JSON', false, text.slice(0, 80))
		return
	}
	check('/api/champions has version 1', body.version === 1, `version ${body.version}`)
	check(
		'/api/champions lists at least 150 champions',
		(body.champions?.length ?? 0) >= 150,
		`${body.champions?.length}`
	)
	check('/api/champions has the Mayhem values', body.mayhem?.available === true)
	const wukong = body.champions?.find(champion => champion.apiName === 'MonkeyKing')
	check('/api/champions names MonkeyKing "Wukong"', wukong?.name === 'Wukong', `${wukong?.name}`)
}

async function checkInfoApi(app: App) {
	const { response, text } = await get(app, '/api/refresh/info')
	check('/api/refresh/info answers 200', response.status === 200, `status ${response.status}`)
	let body: { championsCount?: number; patchVersion?: string; age?: number; mayhem?: { championsCount?: number } } = {}
	try {
		body = JSON.parse(text)
	} catch {
		check('/api/refresh/info returns JSON', false, text.slice(0, 80))
		return
	}
	check('/api/refresh/info counts the champions', (body.championsCount ?? 0) >= 150, `${body.championsCount}`)
	check('/api/refresh/info gives the patch', body.patchVersion === 'V26.21', `${body.patchVersion}`)
	check('/api/refresh/info gives the age of the data', typeof body.age === 'number' && body.age < 60 * 60 * 1000)
	check('/api/refresh/info counts the Mayhem champions', (body.mayhem?.championsCount ?? 0) > 0)
	check('/api/refresh/info has no debug sample', !('sample' in body))
}

async function checkRefreshIsClosed(app: App) {
	// REFRESH_SECRET is not set here: the scrape must stay closed, with or without a header
	const { response } = await get(app, '/api/refresh', { method: 'POST' })
	check('POST /api/refresh without a secret is refused', response.status === 503, `status ${response.status}`)
	const withHeader = await get(app, '/api/refresh', { method: 'POST', headers: { authorization: 'Bearer guess' } })
	check('POST /api/refresh with a guessed secret is refused', withHeader.response.status === 503)
}

async function checkStaticFiles(app: App) {
	for (const [pathname, type] of [
		['/images/champions/Aatrox_splash.jpg', 'image/jpeg'],
		['/images/champions/MonkeyKing_splash.jpg', 'image/jpeg'],
		['/favicon.ico', 'image/'],
		['/robots.txt', 'text/plain'],
	]) {
		const response = await fetch(`${app.url}${pathname}`, { signal: AbortSignal.timeout(30_000) })
		await response.arrayBuffer()
		check(`${pathname} answers 200`, response.status === 200, `status ${response.status}`)
		check(`${pathname} is ${type}`, (response.headers.get('content-type') ?? '').includes(type))
	}
	const missing = await get(app, '/this-page-does-not-exist')
	check('an unknown page answers 404', missing.response.status === 404, `status ${missing.response.status}`)
}

async function main() {
	if (!existsSync(path.join(ROOT, '.next/BUILD_ID'))) {
		console.error('No build found: run `pnpm build` first')
		process.exit(1)
	}

	const pocketbase = await startFakePocketBase()
	const app = startApp(await freePort(), pocketbase.url)

	try {
		await waitUntilUp(app)
		await checkHealth(app)
		await checkHome(app)
		await checkChampionsApi(app)
		await checkInfoApi(app)
		await checkRefreshIsClosed(app)
		await checkStaticFiles(app)

		check('the app read PocketBase with its token', pocketbase.reads > 0, `${pocketbase.reads} reads`)
		check('PocketBase refused no request', pocketbase.refused === 0, `${pocketbase.refused} refused`)
		check('the app wrote nothing to PocketBase', pocketbase.writes === 0, `${pocketbase.writes} writes`)
		const errorLines = app.output.filter(line => ERROR_LOG.test(line))
		check('the server logged no error', errorLines.length === 0, errorLines.slice(0, 5).join(' | '))
	} catch (error) {
		failures.push(`the test could not run: ${error instanceof Error ? error.message : String(error)}`)
	} finally {
		await stopApp(app)
		await new Promise(resolve => pocketbase.server.close(resolve))
	}

	console.log(`Smoke test: ${passed.length} checks passed, ${failures.length} failed`)
	if (failures.length > 0) {
		for (const failure of failures) console.error(`  ✗ ${failure}`)
		console.error('\nLast lines of the app:')
		for (const line of app.output.slice(-30)) console.error(`  ${line}`)
		process.exit(1)
	}
}

main()

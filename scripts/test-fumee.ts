/**
 * Smoke test: starts the built app the way production does (`next start`) and checks that
 * the pages answer with the content a visitor expects.
 *
 * PocketBase is replaced by a local server (`scripts/appli-test.ts`); nothing outside this machine
 * is called. A second instance of the app runs in front of a PocketBase that is out of order.
 *
 * Run after `pnpm build`: `pnpm test:smoke`. Exits with code 1 and lists what failed.
 * Not covered: what only happens in a browser (see `e2e/`), the real PocketBase, the wiki.
 */
import {
	type App,
	buildExists,
	ERROR_TEXTS,
	freePort,
	PATCH,
	startApp,
	startFakePocketBase,
	stopApp,
	TOKEN,
	waitUntilUp,
} from './appli-test'

const failures: string[] = []
const passed: string[] = []

function check(name: string, ok: boolean, detail = ''): void {
	if (ok) passed.push(name)
	else failures.push(detail ? `${name} (${detail})` : name)
}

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
	check(
		'/ shows the patch of the data',
		new RegExp(`Last patch : (?:<!-- -->)?${PATCH.replace('.', '\\.')}`).test(text)
	)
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
	check('/api/refresh/info gives the patch', body.patchVersion === PATCH, `${body.patchVersion}`)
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

/** PocketBase answers 500: the visitor gets a clean page, the API says 503 and the app stays up */
async function checkOutage(app: App, pocketbaseUrl: string) {
	const home = await get(app, '/')
	check('outage: / answers 200', home.response.status === 200, `status ${home.response.status}`)
	check('outage: / shows no champion card', !/<h3[^>]*>/.test(home.text))
	// Also proves that ERROR_TEXTS, used by the other checks, still matches what the page says
	check(
		'outage: / shows one of the known error messages',
		ERROR_TEXTS.some(error => home.text.includes(error))
	)

	const champions = await get(app, '/api/champions')
	check('outage: /api/champions answers 503', champions.response.status === 503, `status ${champions.response.status}`)
	check(
		'outage: /api/champions stays readable from other origins',
		champions.response.headers.has('access-control-allow-origin')
	)
	check(
		'outage: /api/champions is not cached',
		!(champions.response.headers.get('cache-control') ?? '').includes('max-age=300')
	)

	const health = await get(app, '/api/health')
	check('outage: /api/health answers 200', health.response.status === 200, `status ${health.response.status}`)

	for (const [name, text] of [
		['/', home.text],
		['/api/champions', champions.text],
	]) {
		check(`outage: ${name} does not give the token away`, !text.includes(TOKEN))
		check(`outage: ${name} does not give the PocketBase address away`, !text.includes(pocketbaseUrl))
	}
}

/** Runs the checks on a new instance of the app; returns its output */
async function withApp(
	options: { down?: boolean },
	checks: (app: App, pocketbase: Awaited<ReturnType<typeof startFakePocketBase>>) => Promise<void>
): Promise<string[]> {
	const pocketbase = await startFakePocketBase(options)
	const app = startApp(await freePort(), pocketbase.url)
	try {
		await waitUntilUp(app)
		await checks(app, pocketbase)
		check('the app read PocketBase with its token', pocketbase.reads > 0, `${pocketbase.reads} reads`)
		check('PocketBase refused no request', pocketbase.refused === 0, `${pocketbase.refused} refused`)
		check('the app wrote nothing to PocketBase', pocketbase.writes === 0, `${pocketbase.writes} writes`)
	} catch (error) {
		failures.push(`the test could not run: ${error instanceof Error ? error.message : String(error)}`)
	} finally {
		await stopApp(app)
		await new Promise(resolve => pocketbase.server.close(resolve))
	}
	return app.output
}

async function main() {
	if (!buildExists()) {
		console.error('No build found: run `pnpm build` first')
		process.exit(1)
	}

	const output = await withApp({}, async app => {
		await checkHealth(app)
		await checkHome(app)
		await checkChampionsApi(app)
		await checkInfoApi(app)
		await checkRefreshIsClosed(app)
		await checkStaticFiles(app)
	})
	const errorLines = output.filter(line => ERROR_LOG.test(line))
	check('the server logged no error', errorLines.length === 0, errorLines.slice(0, 5).join(' | '))

	// Its own instance: the errors it logs are expected, and Next may keep an answer for an hour
	const outageOutput = await withApp({ down: true }, (app, pocketbase) => checkOutage(app, pocketbase.url))

	console.log(`Smoke test: ${passed.length} checks passed, ${failures.length} failed`)
	if (failures.length > 0) {
		for (const failure of failures) console.error(`  ✗ ${failure}`)
		for (const [name, lines] of [
			['the app', output],
			['the app without PocketBase', outageOutput],
		] as const) {
			console.error(`\nLast lines of ${name}:`)
			for (const line of lines.slice(-30)) console.error(`  ${line}`)
		}
		process.exit(1)
	}
}

main()

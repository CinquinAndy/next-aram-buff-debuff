/**
 * Integration test of the whole refresh chain with the network mocked at the fetch level:
 * sources (wiki, GitHub snapshot) → parse → validation → PocketBase, and the background refresh.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChampionData } from '@/app/lib/types'
import type { WikiFetchResult } from '@/app/services/PocketBaseService'
import { fixture } from './helpers'

vi.mock('@/app/services/ImageService', () => ({
	ImageService: { getInstance: () => ({ ensureChampionImages: async () => new Map<string, string>() }) },
}))

const WIKI = 'https://wiki.leagueoflegends.com/en-us/Module:ChampionData/data'
const SNAPSHOT = 'https://raw.githubusercontent.com/CinquinAndy/next-aram-buff-debuff/donnees-wiki/ChampionData.lua'
const DDRAGON = 'https://ddragon.leagueoflegends.com/api/versions.json'
const MAYHEM = 'https://wiki.leagueoflegends.com/en-us/ARAM:_Mayhem'
const MAYHEM_SNAPSHOT =
	'https://raw.githubusercontent.com/CinquinAndy/next-aram-buff-debuff/donnees-wiki/ARAM_Mayhem.html'
const PB_RECORDS = 'https://lol.andy-cinquin.fr/api/collections/data/records'
const PB_RECORD = `${PB_RECORDS}/latestaramdata1`

const page = fixture('module-page.html')
const mayhemPage = fixture('mayhem-page.html')

type Responder = (init?: RequestInit) => Response

interface FakeNetwork {
	routes: Map<string, Responder>
	saved: WikiFetchResult[]
	requests: { url: string; init?: RequestInit }[]
}

function text(body: string, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(body, { status, headers })
}

/** Stored record as PocketBase returns it */
function pbRecord(content: Partial<WikiFetchResult> & { data: ChampionData; timestamp: number }): Response {
	return text(JSON.stringify({ id: 'latestaramdata1', content }), 200, { 'content-type': 'application/json' })
}

function installNetwork(stored?: Partial<WikiFetchResult> & { data: ChampionData; timestamp: number }): FakeNetwork {
	const network: FakeNetwork = { routes: new Map(), saved: [], requests: [] }
	network.routes.set(WIKI, () => text(page, 200, { 'last-modified': 'Thu, 22 Oct 2026 06:00:04 GMT' }))
	network.routes.set(SNAPSHOT, () => text('404: Not Found', 404))
	network.routes.set(MAYHEM, () => text(mayhemPage, 200, { 'last-modified': 'Sat, 14 Nov 2026 01:30:00 GMT' }))
	network.routes.set(MAYHEM_SNAPSHOT, () => text('404: Not Found', 404))
	network.routes.set(DDRAGON, () => text(JSON.stringify(['16.21.1', '16.20.1'])))
	network.routes.set(PB_RECORD, init => {
		if (init?.method === 'PATCH') {
			network.saved.push(JSON.parse(String(init.body)).content)
			return text('{}')
		}
		return stored ? pbRecord(stored) : text('{"message":"not found"}', 404)
	})

	vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
		network.requests.push({ url, init })
		const route = network.routes.get(url)
		if (!route) throw new Error(`unexpected request to ${url}`)
		return route(init)
	})
	return network
}

/** The services are singletons: load fresh modules for every test */
async function loadService() {
	vi.resetModules()
	const { WikiDataService } = await import('@/app/services/WikiDataService')
	return WikiDataService.getInstance()
}

async function storedV2523(): Promise<{ data: ChampionData; timestamp: number; patchVersion: string }> {
	const { parseChampionData } = await import('@/app/lib/wikiParser')
	const data = parseChampionData(page)
	for (const champion of Object.values(data)) {
		if (champion.fullData) champion.fullData.changes = 'V25.23'
	}
	return { data, timestamp: Date.now() - 340 * 24 * 3600 * 1000, patchVersion: 'V25.23' }
}

beforeEach(() => {
	vi.spyOn(console, 'info').mockImplementation(() => {})
	vi.spyOn(console, 'warn').mockImplementation(() => {})
	vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
	vi.restoreAllMocks()
})

describe('refresh chain', () => {
	it('fetches the wiki page, validates it and saves it with the current patch', async () => {
		const network = installNetwork(await storedV2523())
		const service = await loadService()

		const result = await service.getData({ forceRefresh: true })

		// A cached copy could be older than the stored data, or hide that PocketBase is down
		expect(network.requests[0]).toMatchObject({ url: PB_RECORD, init: { method: 'GET', cache: 'no-store' } })
		expect(result.fromCache).toBe(false)
		expect(result.source).toBe('wiki')
		expect(result.patchVersion).toBe('V26.21')
		expect(result.dataRevision).toBe('V26.21')
		expect(result.sourceUpdatedAt).toBe('2026-10-22T06:00:04.000Z')
		expect(Object.keys(result.data)).toHaveLength(173)

		expect(network.saved).toHaveLength(1)
		expect(network.saved[0].patchVersion).toBe('V26.21')
		expect(Object.keys(network.saved[0].data)).toHaveLength(173)

		const wikiRequest = network.requests.find(request => request.url === WIKI)
		const headers = new Headers(wikiRequest?.init?.headers)
		expect(headers.get('user-agent')).toMatch(/^AramBalancesChecker\//)
		expect(headers.get('cookie')).toBeNull()
	})

	it('falls back to the GitHub snapshot when the wiki answers 403', async () => {
		const network = installNetwork(await storedV2523())
		network.routes.set(WIKI, () => text('<title>Just a moment...</title>', 403, { 'cf-mitigated': 'challenge' }))
		network.routes.set(SNAPSHOT, () => text(fixture('module-page.html')))
		const service = await loadService()

		const result = await service.getData({ forceRefresh: true })

		expect(result.fromCache).toBe(false)
		expect(result.source).toBe('github-snapshot')
		expect(network.saved).toHaveLength(1)
	})

	it('keeps the stored data, untouched, when every source fails', async () => {
		const stored = await storedV2523()
		const network = installNetwork(stored)
		network.routes.set(WIKI, () => text('<title>Just a moment...</title>', 403))
		const service = await loadService()

		const result = await service.getData({ forceRefresh: true })

		expect(result.fromCache).toBe(true)
		expect(result.patchVersion).toBe('V25.23')
		expect(network.saved).toHaveLength(0)
	})

	it('never saves an empty or partial page', async () => {
		const network = installNetwork(await storedV2523())
		const truncated = `${page.slice(0, Math.floor(page.length / 3))}\n}\n-- </pre>`
		network.routes.set(WIKI, () => text(truncated))
		network.routes.set(SNAPSHOT, () => text('<pre>-- &lt;pre&gt;\nreturn {\n}\n-- &lt;/pre&gt;</pre>'))
		const service = await loadService()

		const result = await service.getData({ forceRefresh: true })

		expect(result.fromCache).toBe(true)
		expect(network.saved).toHaveLength(0)
	})

	it('throws when nothing is stored and every source fails', async () => {
		const network = installNetwork()
		network.routes.set(WIKI, () => text('', 500))
		const service = await loadService()

		await expect(service.getData({ forceRefresh: true })).rejects.toThrow(/No source gave valid data/)
		expect(network.saved).toHaveLength(0)
	})

	it('saves the Mayhem overrides with the champion data', async () => {
		const network = installNetwork(await storedV2523())
		const service = await loadService()

		const result = await service.getData({ forceRefresh: true })

		expect(result.mayhem?.champions).toHaveLength(71)
		expect(result.mayhem?.source).toBe('wiki')
		expect(result.mayhem?.sourceUpdatedAt).toBe('2026-11-14T01:30:00.000Z')
		expect(network.saved[0].mayhem?.champions).toHaveLength(71)
	})

	it('falls back to the Mayhem snapshot, then keeps the stored Mayhem data', async () => {
		const stored = await storedV2523()
		const storedMayhem = { champions: [], globalChanges: ['stored'], source: 'wiki' }
		const network = installNetwork({ ...stored, mayhem: storedMayhem })
		network.routes.set(MAYHEM, () => text('<title>Just a moment...</title>', 403))
		network.routes.set(MAYHEM_SNAPSHOT, () => text(mayhemPage))
		let service = await loadService()

		const fromSnapshot = await service.getData({ forceRefresh: true })
		expect(fromSnapshot.mayhem?.source).toBe('github-snapshot')

		network.routes.set(MAYHEM_SNAPSHOT, () => text('', 500))
		service = await loadService()
		const kept = await service.getData({ forceRefresh: true })
		expect(kept.fromCache).toBe(false)
		expect(kept.mayhem).toEqual(storedMayhem)
		expect(network.saved.at(-1)?.mayhem).toEqual(storedMayhem)
	})

	it.each<[string, Responder]>([
		['PocketBase answers 500', () => text('{"status":500,"message":"Something went wrong."}', 500)],
		['the token is refused', () => text('{"status":403,"message":"Only superusers can perform this action."}', 403)],
		['a proxy answers 404 instead of PocketBase', () => text('404 page not found', 404)],
		['the answer is a web page', () => text('<html></html>')],
		['the answer is not the record', () => text('{"message":"starting"}')],
		[
			'the connection fails',
			() => {
				throw new TypeError('fetch failed')
			},
		],
	])('writes nothing when the stored data cannot be read: %s', async (_case, failedRead) => {
		const network = installNetwork()
		const write = network.routes.get(PB_RECORD) as Responder
		network.routes.set(PB_RECORD, init => (init?.method === 'PATCH' ? write(init) : failedRead(init)))
		network.routes.set(MAYHEM, () => text('', 500))
		const service = await loadService()

		await expect(service.getData({ forceRefresh: true })).rejects.toThrow('PocketBase could not be read')
		expect(network.saved).toHaveLength(0)
	})

	it.each<[string, Responder]>([
		['there is no record', () => text('{"status":404,"message":"The requested resource wasn\'t found."}', 404)],
		['the record is empty', () => text('{"id":"latestaramdata1","content":null}')],
	])('saves the first data, even without Mayhem, when %s', async (_case, read) => {
		const network = installNetwork()
		const write = network.routes.get(PB_RECORD) as Responder
		network.routes.set(PB_RECORD, init => (init?.method === 'PATCH' ? write(init) : read(init)))
		network.routes.set(MAYHEM, () => text('', 500))
		const service = await loadService()

		const result = await service.getData({ forceRefresh: true })
		expect(result.saved).toBe(true)
		expect(network.saved).toHaveLength(1)
	})

	it('refreshes fresh data that has no Mayhem overrides yet', async () => {
		const stored = await storedV2523()
		const network = installNetwork({ ...stored, timestamp: Date.now() })
		const service = await loadService()

		const cached = await service.getDataFromCache()
		expect(cached.mayhem).toBeUndefined()

		await vi.waitFor(() => expect(network.saved).toHaveLength(1))
		expect(network.saved[0].mayhem?.champions).toHaveLength(71)
	})

	it('does not refresh fresh data that has its Mayhem overrides', async () => {
		const stored = await storedV2523()
		const network = installNetwork({ ...stored, timestamp: Date.now(), mayhem: { champions: [], globalChanges: [] } })
		const service = await loadService()

		await service.getDataFromCache()
		await new Promise(resolve => setTimeout(resolve, 50))
		expect(network.saved).toHaveLength(0)
	})

	it('falls back to the data revision when Data Dragon is unreachable', async () => {
		const network = installNetwork(await storedV2523())
		network.routes.set(DDRAGON, () => text('', 503))
		const service = await loadService()

		const result = await service.getData({ forceRefresh: true })
		expect(result.patchVersion).toBe('V26.21')
	})

	it('refreshes stale data in the background when the page reads the cache', async () => {
		const network = installNetwork(await storedV2523())
		const service = await loadService()

		const cached = await service.getDataFromCache()
		expect(cached.patchVersion).toBe('V25.23')

		await vi.waitFor(() => expect(network.saved).toHaveLength(1))
		expect(network.saved[0].patchVersion).toBe('V26.21')
	})
})

describe('saving to PocketBase', () => {
	const writes = (network: FakeNetwork) =>
		network.requests
			.filter(request => request.init?.method === 'PATCH' || request.init?.method === 'POST')
			.map(request => `${request.init?.method} ${request.url}`)

	/** The record is missing (404) or closed (403) for writes; what a POST creates goes to `created` */
	async function installRefusedUpdate(updateStatus: number, createStatus = 200) {
		const network = installNetwork(await storedV2523())
		const read = network.routes.get(PB_RECORD) as Responder
		network.routes.set(PB_RECORD, init => (init?.method === 'PATCH' ? text('{}', updateStatus) : read(init)))
		const created: { id: string; content: WikiFetchResult }[] = []
		network.routes.set(PB_RECORDS, init => {
			if (createStatus === 200) created.push(JSON.parse(String(init?.body)))
			return text('{}', createStatus)
		})
		return { network, created }
	}

	it('creates the record, under its fixed id, when there is none to update', async () => {
		const { network, created } = await installRefusedUpdate(404)
		const service = await loadService()

		await service.getData({ forceRefresh: true })

		expect(writes(network)).toEqual([`PATCH ${PB_RECORD}`, `POST ${PB_RECORDS}`])
		expect(created).toHaveLength(1)
		expect(created[0].id).toBe('latestaramdata1')
		expect(created[0].content.patchVersion).toBe('V26.21')
		expect(Object.keys(created[0].content.data)).toHaveLength(173)
	})

	it('does not create a record when the update is refused', async () => {
		const { network, created } = await installRefusedUpdate(403)
		const service = await loadService()

		const result = await service.getData({ forceRefresh: true })

		expect(result.fromCache).toBe(false)
		expect(result.saved).toBe(false)
		expect(writes(network)).toEqual([`PATCH ${PB_RECORD}`])
		expect(created).toHaveLength(0)
	})

	it('waits before trying again when nothing could be saved', async () => {
		const { network, created } = await installRefusedUpdate(404, 403)
		const service = await loadService()

		await service.getData({ forceRefresh: true })
		expect(created).toHaveLength(0)
		expect(writes(network)).toHaveLength(2)

		// The stored data is still old, but the next page view must not start the whole refresh again
		await service.getDataFromCache()
		await new Promise(resolve => setTimeout(resolve, 50))
		expect(writes(network)).toHaveLength(2)
	})

	/** POST /api/refresh with the real services behind it */
	async function refreshRoute() {
		vi.resetModules()
		vi.stubEnv('REFRESH_SECRET', 'secret-de-test')
		const { POST } = await import('@/app/api/refresh/route')
		const response = await POST(
			new Request('http://localhost/api/refresh', {
				method: 'POST',
				headers: { authorization: 'Bearer secret-de-test' },
			})
		)
		return { status: response.status, body: await response.json() }
	}

	/** What PocketBase answers when the id is already taken (0.43) */
	const DUPLICATE_ID = JSON.stringify({
		data: { id: { code: 'validation_not_unique', message: 'Value must be unique.' } },
		message: 'Failed to create record.',
		status: 400,
	})

	it.each([
		['the update is refused', 403, 200, 1],
		['the creation is refused', 404, 403, 2],
		['PocketBase is down', 500, 200, 1],
	])('POST /api/refresh answers 502 when %s', async (_case, updateStatus, createStatus, writesCount) => {
		const { network } = await installRefusedUpdate(updateStatus, createStatus)

		const { status, body } = await refreshRoute()

		expect(status).toBe(502)
		expect(body.success).toBe(false)
		expect(body.error).toMatch(/PocketBase did not save/)
		// Not taken for a bad source: the next one is not tried
		expect(writes(network)).toHaveLength(writesCount)
		expect(network.requests.some(request => request.url === SNAPSHOT)).toBe(false)
	})

	it('POST /api/refresh answers 502 when PocketBase cannot be reached for the write', async () => {
		const { network } = await installRefusedUpdate(404)
		network.routes.set(PB_RECORDS, () => {
			throw new TypeError('fetch failed')
		})

		expect((await refreshRoute()).status).toBe(502)
	})

	it('POST /api/refresh answers 200 when the data is saved, updated or created', async () => {
		installNetwork(await storedV2523())
		expect(await refreshRoute()).toMatchObject({ status: 200, body: { success: true } })

		await installRefusedUpdate(404)
		expect(await refreshRoute()).toMatchObject({ status: 200, body: { success: true } })
	})

	it('updates the record when another refresh has just created it', async () => {
		const { network } = await installRefusedUpdate(404)
		network.routes.set(PB_RECORDS, () => {
			network.routes.set(PB_RECORD, () => text('{}'))
			return text(DUPLICATE_ID, 400)
		})

		expect(await refreshRoute()).toMatchObject({ status: 200, body: { success: true } })
		expect(writes(network)).toEqual([`PATCH ${PB_RECORD}`, `POST ${PB_RECORDS}`, `PATCH ${PB_RECORD}`])
	})

	it('fails when the record exists but PocketBase keeps refusing to update it', async () => {
		const { network } = await installRefusedUpdate(404)
		network.routes.set(PB_RECORDS, () => text(DUPLICATE_ID, 400))

		expect((await refreshRoute()).status).toBe(502)
		expect(writes(network)).toHaveLength(3)
	})

	it('reports a background refresh that was not saved, and still serves the stored data', async () => {
		await installRefusedUpdate(403)
		const service = await loadService()

		const cached = await service.getDataFromCache()
		expect(cached.patchVersion).toBe('V25.23')

		await vi.waitFor(() =>
			expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/Background refresh failed, PocketBase/))
		)
		expect(console.info).not.toHaveBeenCalledWith('WikiDataService: Background refresh done', expect.anything())
	})
})

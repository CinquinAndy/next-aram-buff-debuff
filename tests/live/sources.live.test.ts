/**
 * Live checks against the real sources. They fail when the data is empty, refused or old:
 * - the wiki module page parses into a valid data set,
 * - its data revision is at most MAX_PATCH_LAG patches behind the current game patch,
 * - every champion of the wiki has its image in the repository: `next start` does not serve
 *   a file added to public/ while it runs, so a new champion stays without image until then,
 * - with PROD_URL set, the production site serves the current patch and fresh data, its page
 *   shows the champions (it answers 200 even when broken) and its images load. GET requests only.
 * Run by the scheduled `donnees-wiki` workflow, not on pull requests.
 */
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { SOURCES_CONFIG } from '@/app/config/sources'
import { checkFreshness, MIN_CHAMPIONS, validateChampionData } from '@/app/lib/dataValidation'
import { MIN_MAYHEM_CHAMPIONS, validateMayhemData } from '@/app/lib/mayhem'
import { parseMayhemPage } from '@/app/lib/mayhemParser'
import { dataRevision, patchFromDdragonVersion } from '@/app/lib/patchVersion'
import { parseChampionData } from '@/app/lib/wikiParser'
import { HttpService } from '@/app/services/http'
import { ERROR_TEXTS } from '../../scripts/appli-test'

async function currentPatch(): Promise<string | undefined> {
	const { text } = await HttpService.fetchText(SOURCES_CONFIG.DDRAGON_VERSIONS_URL, 'application/json')
	return patchFromDdragonVersion(JSON.parse(text)[0])
}

describe('wiki module page', () => {
	it('parses into a valid, up-to-date data set', async () => {
		const { text } = await HttpService.fetchText(SOURCES_CONFIG.DATA_SOURCES[0].url)
		const data = parseChampionData(text)

		const validation = validateChampionData(data)
		expect(validation.errors).toEqual([])

		const freshness = checkFreshness(dataRevision(data), await currentPatch())
		expect(freshness.error).toBeUndefined()
	})

	it('has only champions whose image is in public/images/champions', async () => {
		const { text } = await HttpService.fetchText(SOURCES_CONFIG.DATA_SOURCES[0].url)
		// Exact case, as on the server; same file name as ImageService and ChampionCard
		const files = new Set(readdirSync(path.resolve(__dirname, '../../public/images/champions')))
		const missing = Object.values(parseChampionData(text))
			.map(({ name }) => `${name === 'Wukong' ? 'MonkeyKing' : name.replace(/[^a-zA-Z0-9]/g, '')}_splash.jpg`)
			.filter(file => !files.has(file))
		expect(missing, 'add these files (Data Dragon, img/champion/splash/<name>_0.jpg)').toEqual([])
	})
})

describe('ARAM: Mayhem page', () => {
	it('parses into overrides that match the champions of the module', async () => {
		const module = await HttpService.fetchText(SOURCES_CONFIG.DATA_SOURCES[0].url)
		const page = await HttpService.fetchText(SOURCES_CONFIG.MAYHEM_SOURCES[0].url)

		const validation = validateMayhemData(parseMayhemPage(page.text), parseChampionData(module.text))
		expect(validation.errors).toEqual([])
	})
})

describe.runIf(process.env.PROD_URL)('production site', () => {
	it('serves the current patch and recent data', async () => {
		const response = await fetch(`${process.env.PROD_URL}/api/refresh/info`, { cache: 'no-store' })
		expect(response.status).toBe(200)
		const info = await response.json()

		expect(info.championsCount).toBeGreaterThanOrEqual(MIN_CHAMPIONS)
		const patch = await currentPatch()
		expect(info.patchVersion).toBe(patch)
		expect(checkFreshness(info.dataRevision, patch).error).toBeUndefined()
		expect(info.mayhem?.championsCount).toBeGreaterThanOrEqual(MIN_MAYHEM_CHAMPIONS)
	})
	it('shows the champions on its page, with images that load', async () => {
		const response = await fetch(`${process.env.PROD_URL}/`, { cache: 'no-store' })
		expect(response.status).toBe(200)
		const html = await response.text()

		const cards = html.match(/<h3[^>]*>[^<]+<\/h3>/g) ?? []
		expect(cards.length).toBeGreaterThanOrEqual(MIN_CHAMPIONS)
		expect(ERROR_TEXTS.filter(error => html.includes(error))).toEqual([])

		const image = html.match(/\/_next\/image\?[^"\s]+/)?.[0].replaceAll('&amp;', '&')
		expect(image).toBeDefined()
		const imageResponse = await fetch(`${process.env.PROD_URL}${image}`, { cache: 'no-store' })
		expect(imageResponse.status).toBe(200)
		expect(imageResponse.headers.get('content-type')).toMatch(/^image\//)
		expect((await imageResponse.arrayBuffer()).byteLength).toBeGreaterThan(0)
	})
})

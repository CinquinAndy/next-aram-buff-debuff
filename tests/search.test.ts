import { describe, expect, it } from 'vitest'
import type { Champion } from '@/app/lib/types'
import { parseChampionData } from '@/app/lib/wikiParser'
import { championDisplayName, matchesSearch } from '@/app/utils/aramUtils'
import { fixture } from './helpers'

const champions = Object.values(parseChampionData(fixture('module-page.html')))
const search = (term: string) => champions.filter(champion => matchesSearch(champion, term)).map(championDisplayName)

describe('search', () => {
	it.each([
		['Lee Sin', 'Lee Sin'],
		['leesin', 'Lee Sin'],
		['  lee  sin ', 'Lee Sin'],
		['Renata Glasc', 'Renata Glasc'],
		['Nunu & Willump', 'Nunu & Willump'],
		["Cho'Gath", "Cho'Gath"],
		['chogath', "Cho'Gath"],
		['Wukong', 'Wukong'],
		['Miss Fortune', 'Miss Fortune'],
		['Dr. Mundo', 'Dr. Mundo'],
	])('"%s" finds %s only', (term, name) => {
		expect(search(term)).toEqual([name])
	})

	it('finds every champion by the name on its card', () => {
		const lost = champions.filter(champion => !matchesSearch(champion, championDisplayName(champion)))
		expect(lost).toEqual([])
	})

	it('shows everyone when the field is empty, and no one for a text without letters', () => {
		expect(search('')).toHaveLength(champions.length)
		expect(search('  ')).toHaveLength(champions.length)
		expect(search('123')).toEqual([])
		expect(search("'&")).toEqual([])
	})

	it('still works on data saved before the display name was read', () => {
		const old = { id: '64', name: 'LeeSin' } as Champion
		expect(championDisplayName(old)).toBe('LeeSin')
		expect(matchesSearch(old, 'Lee Sin')).toBe(true)
	})
})

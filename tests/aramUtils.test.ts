import { describe, expect, it } from 'vitest'
import { applyMayhem } from '@/app/lib/mayhem'
import { parseMayhemPage } from '@/app/lib/mayhemParser'
import type { AramStats, Champion } from '@/app/lib/types'
import { parseChampionData } from '@/app/lib/wikiParser'
import {
	analyzeChampionStats,
	calculateModificationScoreForMode,
	calculateModificationScoreFromStats,
	DEFAULT_GAME_MODE_STATS,
	formatStatValue,
	getAvailableGameModes,
	getGameModeStats,
	hasGameModeModifications,
} from '@/app/utils/aramUtils'
import { fixture } from './helpers'

const stats = (changes: Partial<AramStats>): AramStats => ({ ...DEFAULT_GAME_MODE_STATS, ...changes })
const champion = (changes: Partial<Champion>): Champion => ({ id: '1', name: 'Test', aram: stats({}), ...changes })

describe('score', () => {
	it('is zero without modification', () => {
		expect(calculateModificationScoreFromStats(stats({}))).toEqual({
			total: 0,
			buffs: 0,
			nerfs: 0,
			buffCount: 0,
			nerfCount: 0,
			highestBuff: 0,
			lowestNerf: 0,
		})
	})

	it('counts more damage dealt as a buff and more damage taken as a nerf', () => {
		expect(calculateModificationScoreFromStats(stats({ dmg_dealt: 1.1 })).total).toBeCloseTo(12)
		expect(calculateModificationScoreFromStats(stats({ dmg_dealt: 0.9 })).total).toBeCloseTo(-12)
		expect(calculateModificationScoreFromStats(stats({ dmg_taken: 1.1 })).total).toBeCloseTo(-12)
		expect(calculateModificationScoreFromStats(stats({ dmg_taken: 0.9 })).total).toBeCloseTo(12)
	})

	it('reads ability haste as a flat value, not a percentage', () => {
		expect(calculateModificationScoreFromStats(stats({ ability_haste: 20 })).total).toBeCloseTo(16)
		expect(calculateModificationScoreFromStats(stats({ ability_haste: -10 })).total).toBeCloseTo(-8)
	})

	it('adds buffs and nerfs separately', () => {
		const score = calculateModificationScoreFromStats(stats({ dmg_dealt: 1.05, dmg_taken: 1.1, healing: 1.2 }))
		expect(score.buffs).toBeCloseTo(26)
		expect(score.nerfs).toBeCloseTo(12)
		expect(score.total).toBeCloseTo(14)
		expect(score.buffCount).toBe(2)
		expect(score.nerfCount).toBe(1)
		expect(score.highestBuff).toBeCloseTo(20)
		expect(score.lowestNerf).toBeCloseTo(12)
	})
})

describe('buff and nerf counts', () => {
	it('inverts damage taken and skips unmodified values', () => {
		expect(analyzeChampionStats(stats({ dmg_taken: 0.95, shielding: 0.8, tenacity: 1.2 }))).toEqual({
			hasBuffs: true,
			hasNerfs: true,
			buffCount: 2,
			nerfCount: 1,
		})
		expect(analyzeChampionStats(stats({}))).toEqual({ hasBuffs: false, hasNerfs: false, buffCount: 0, nerfCount: 0 })
	})
})

describe('formatStatValue', () => {
	it.each([
		['dmg_dealt', 1.05, '+5.0%'],
		['dmg_dealt', 0.9, '-10.0%'],
		['healing', 1, '0.0%'],
		['attack_speed', 1.025, '+2.5%'],
		['ability_haste', 20, '+20'],
		['ability_haste', -10, '-10'],
	])('%s %d is shown as %s', (stat, value, shown) => {
		expect(formatStatValue(stat, value)).toBe(shown)
	})
})

describe('modes', () => {
	it('always offers Mayhem and ARAM, and the others when a champion has data for them', () => {
		expect(getAvailableGameModes({ 1: champion({}) })).toEqual(['mayhem', 'aram'])

		const withUrf = champion({ fullData: { id: 1, apiname: 'Test', gameModes: { aram: {}, urf: { dmg_dealt: 1.1 } } } })
		expect(getAvailableGameModes({ 1: champion({}), 2: withUrf })).toEqual(['mayhem', 'aram', 'urf'])
	})

	it('takes the values of the chosen mode', () => {
		const aram = stats({ dmg_dealt: 1.05 })
		const mayhem = { stats: stats({ dmg_dealt: 1.2 }), overridden: ['dmg_dealt' as const], abilities: [] }
		const tested = champion({
			aram,
			mayhem,
			fullData: { id: 1, apiname: 'Test', gameModes: { urf: { dmg_taken: 1.1 } } },
		})

		expect(getGameModeStats(tested, 'aram')).toEqual(aram)
		expect(getGameModeStats(tested, 'mayhem')).toEqual(mayhem.stats)
		expect(getGameModeStats(tested, 'urf')).toEqual(stats({ dmg_taken: 1.1 }))
		expect(calculateModificationScoreForMode(tested, 'urf').total).toBeCloseTo(-12)
	})

	it('falls back to ARAM for Mayhem, and to no change for a mode without data', () => {
		const tested = champion({ aram: stats({ healing: 0.8 }) })
		expect(getGameModeStats(tested, 'mayhem')).toEqual(tested.aram)
		expect(getGameModeStats(tested, 'ofa')).toEqual(DEFAULT_GAME_MODE_STATS)
		expect(hasGameModeModifications(tested, 'aram')).toBe(true)
		expect(hasGameModeModifications(tested, 'ofa')).toBe(false)
	})

	it('gives a finite score to every champion of the wiki in every mode', () => {
		const data = applyMayhem(
			parseChampionData(fixture('module-page.html')),
			parseMayhemPage(fixture('mayhem-page.html'))
		)
		const modes = getAvailableGameModes(data)
		expect(modes).toEqual(expect.arrayContaining(['mayhem', 'aram', 'urf', 'usb', 'ofa', 'nb']))
		for (const mode of modes) {
			const totals = Object.values(data).map(entry => calculateModificationScoreForMode(entry, mode).total)
			expect(totals.every(Number.isFinite), mode).toBe(true)
			expect(
				totals.some(total => total !== 0),
				mode
			).toBe(true)
		}
	})
})

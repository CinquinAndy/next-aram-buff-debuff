import { afterEach, describe, expect, it, vi } from 'vitest'
import { ImageService } from '@/app/services/ImageService'

describe('ImageService', () => {
	afterEach(() => {
		vi.unstubAllGlobals()
	})

	it('finds the art of Wukong and Mega Gnar under their Data Dragon names, without downloading', async () => {
		// public/images/champions holds MonkeyKing_splash.jpg and Gnar_splash.jpg: nothing to fetch
		const fetchMock = vi.fn(() => Promise.reject(new Error('no network in this test')))
		vi.stubGlobal('fetch', fetchMock)
		const service = ImageService.getInstance()

		await expect(service.ensureChampionImage('Wukong')).resolves.toBe('/images/champions/MonkeyKing_splash.jpg')
		await expect(service.ensureChampionImage('GnarBig')).resolves.toBe('/images/champions/Gnar_splash.jpg')
		await expect(service.ensureChampionImage('Aatrox')).resolves.toBe('/images/champions/Aatrox_splash.jpg')
		expect(fetchMock).not.toHaveBeenCalled()
	})

	it('keeps letters and digits only, so a name cannot leave the image directory', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(() => Promise.reject(new Error('no network in this test')))
		)
		const service = ImageService.getInstance()

		await expect(service.ensureChampionImage('../../Aatrox')).resolves.toBe('/images/champions/Aatrox_splash.jpg')
	})
})

/** What the server sends for the page when the champion data cannot be read */
import { renderToReadableStream } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Page from '@/app/page'

const { fetchPageData } = vi.hoisted(() => ({ fetchPageData: vi.fn() }))
vi.mock('@/app/lib/actions', () => ({ fetchPageData }))

afterEach(() => vi.restoreAllMocks())

async function render(): Promise<string> {
	const stream = await renderToReadableStream(await Page())
	await stream.allReady
	return new Response(stream).text()
}

describe('page without data', () => {
	it.each([
		'No data available in PocketBase. Please call /api/refresh to populate the cache.',
		'connect ECONNREFUSED 10.0.0.1:8090',
	])('shows the same neutral message for "%s", and logs the detail', async message => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {})
		const error = new Error(message)
		fetchPageData.mockRejectedValue(error)

		const html = await render()

		// Listed in ERROR_TEXTS of the smoke test: change both together
		expect(html).toContain('No Data Available')
		expect(html).toContain('Please try again in a few minutes')
		expect(html).not.toMatch(/curl|PocketBase|\/api\/|ECONNREFUSED|10\.0\.0\.1/i)
		expect(log).toHaveBeenCalledWith(expect.any(String), error)
	})
})

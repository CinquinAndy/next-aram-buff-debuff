/** Every page opens in a real browser: status, content, images, no error */
import { PATCH } from '../scripts/appli-test'
import { CHAMPION_COUNT, cards, expect, test } from './base'

test('the home page shows every champion and the patch', async ({ page }) => {
	// Asked by the browser once the page is live, so its scripts ran
	const dataAge = page.waitForResponse('**/api/refresh/info')
	const response = await page.goto('/')

	expect(response?.status()).toBe(200)
	expect((await dataAge).status()).toBe(200)
	await expect(page).toHaveTitle('ARAM Balance Checker')
	await expect(cards(page)).toHaveCount(CHAMPION_COUNT)
	await expect(page.getByText(`Last patch : ${PATCH}`)).toBeVisible()
})

test('the images load', async ({ page, isMobile }) => {
	test.setTimeout(120_000)
	await page.goto('/')
	await expect(cards(page)).toHaveCount(CHAMPION_COUNT)
	const images = page.locator('main img')
	await expect(images).toHaveCount(CHAMPION_COUNT)

	// On a phone, only the images on the screen
	await expect(images.first()).toBeInViewport()
	// They go through /_next/image, which resizes each one the first time
	const notLoaded = (visibleOnly: boolean) =>
		images.evaluateAll((elements, onlyVisible) => {
			const missing = (elements as HTMLImageElement[]).filter(image => {
				const box = image.getBoundingClientRect()
				if (onlyVisible && (box.bottom <= 0 || box.top >= window.innerHeight)) return false
				return !(image.complete && image.naturalWidth > 0)
			})
			// Lazy images only load near the screen: go to the first one still waiting
			if (!onlyVisible) missing.find(image => !image.complete)?.scrollIntoView({ block: 'center' })
			return missing.map(image => image.alt)
		}, visibleOnly)

	await expect.poll(() => notLoaded(isMobile), { timeout: 90_000, intervals: [100] }).toEqual([])
})

test('the page is not wider than the screen', async ({ page }) => {
	await page.goto('/')
	await expect(cards(page)).toHaveCount(CHAMPION_COUNT)

	const width = await page.evaluate(() => document.documentElement.scrollWidth)
	expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
})

/** Without its stylesheet the page keeps its text and images: read styles that only src/app/globals.css gives */
test('the home page is styled', async ({ page }) => {
	await page.goto('/')
	await expect(cards(page)).toHaveCount(CHAMPION_COUNT)

	// Rule written by hand, then Tailwind classes: `max-w-7xl` and the grid of cards
	await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(0, 0, 1)')
	await expect(page.locator('main')).toHaveCSS('max-width', '1280px')
	await expect(page.locator('main > :last-child')).toHaveCSS('display', 'grid')
})

test.describe('unknown address', () => {
	// The browser itself logs the 404 as a console error
	test.use({ checkErrors: false })

	test('shows the 404 page', async ({ page }) => {
		const response = await page.goto('/this-page-does-not-exist')

		expect(response?.status()).toBe(404)
		await expect(page.getByText('This page could not be found.')).toBeVisible()
		// Next styles its own 404 text inline: the link of the layout shows that the stylesheet applies here too
		await expect(page.getByRole('link', { name: 'ForHives' })).toHaveCSS('position', 'fixed')
	})
})

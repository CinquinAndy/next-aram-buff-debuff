import { test as base, expect, type Page } from '@playwright/test'
import { buildRecord } from '../scripts/appli-test'

/** Champions of the fake PocketBase: one card each */
export const CHAMPION_COUNT = Object.keys(buildRecord().content.data).length

/** Every test fails on an error in the console or in the page; warnings do not count */
export const test = base.extend<{ checkErrors: boolean; pageErrors: string[] }>({
	checkErrors: [true, { option: true }],
	pageErrors: [
		async ({ page, checkErrors }, use) => {
			const errors: string[] = []
			page.on('console', message => {
				if (message.type() === 'error') errors.push(`console: ${message.text()} (${message.location().url})`)
			})
			page.on('pageerror', error => errors.push(`page: ${error.message}`))
			await use(errors)
			if (checkErrors) expect(errors, 'errors in the browser').toEqual([])
		},
		{ auto: true },
	],
})

export { expect }

/** Names of the cards, in the order shown */
export const cards = (page: Page) => page.locator('main h3')

/** Scores of the cards ("-6.0"), in the order shown */
export async function scores(page: Page): Promise<number[]> {
	const texts = await page.locator('main span', { hasText: /^-?\d+\.\d$/ }).allTextContents()
	return texts.map(Number)
}

/** What a visitor does: search, change mode, sort, read the age of the data */
import { PATCH } from '../scripts/appli-test'
import { CHAMPION_COUNT, cards, expect, scores, test } from './base'

test('search a champion, then reset', async ({ page }) => {
	await page.goto('/')
	const search = page.getByPlaceholder('Search champions...')

	// The page may not react yet: type again until it does
	await expect(async () => {
		await search.fill('')
		await search.fill('leesin')
		await expect(cards(page)).toHaveCount(1, { timeout: 1000 })
	}).toPass()
	await expect(cards(page)).toHaveText(/^Lee ?Sin$/)

	await search.fill('renata')
	await expect(cards(page)).toHaveText([/^Renata( Glasc)?$/])

	await search.fill('no champion has this name')
	await expect(cards(page)).toHaveCount(0)

	// The reset icon is the only element after the field
	await search.locator('xpath=following-sibling::*').click()
	await expect(search).toHaveValue('')
	await expect(cards(page)).toHaveCount(CHAMPION_COUNT)
})

test('change mode, sort, and read the age of the data', async ({ page }) => {
	await page.goto('/')
	const mode = (name: string) => page.getByRole('button', { name, exact: true })
	const mayhemChanges = page.getByText('Every champion in Mayhem also gets')
	await expect(mayhemChanges).toBeVisible()

	// The page may not react yet: click again until it does (choosing the same mode twice changes nothing)
	await expect(async () => {
		await mode('ARAM').click()
		await expect(mayhemChanges).toBeHidden({ timeout: 1000 })
	}).toPass()
	const aramScores = await scores(page)
	expect(aramScores).toHaveLength(CHAMPION_COUNT)

	await mode('URF').click()
	await expect.poll(() => scores(page)).not.toEqual(aramScores)
	await expect(cards(page)).toHaveCount(CHAMPION_COUNT)

	const byName = await cards(page).allTextContents()
	const sortMenu = page.getByRole('button', { name: 'Champion Name' })
	await sortMenu.click()
	await page.getByRole('menuitem', { name: 'Overall Impact' }).click()
	await expect(page.getByRole('button', { name: 'Overall Impact' })).toBeVisible()
	const impact = (values: number[]) => values.map(Math.abs)
	const strongestFirst = impact(await scores(page))
	expect(strongestFirst).toHaveLength(CHAMPION_COUNT)
	expect(strongestFirst).toEqual([...strongestFirst].sort((a, b) => b - a))
	expect(await cards(page).allTextContents()).not.toEqual(byName)

	await page.getByRole('button', { name: 'Overall Impact' }).locator('xpath=preceding-sibling::button').click()
	await expect.poll(async () => impact(await scores(page))).toEqual([...strongestFirst].reverse())

	const bubble = page.getByRole('button', { name: 'Data freshness' })
	const title = page.getByRole('heading', { name: 'Data freshness' })
	await bubble.click()
	await expect(title).toBeVisible()
	await expect(page.getByText(`Patch: ${PATCH}`)).toBeVisible()
	// The close button has no name; it is the only button of the bubble
	await title.locator('xpath=ancestor::div[.//button][1]').getByRole('button').click()
	await expect(title).toBeHidden()
	await expect(bubble).toBeVisible()
})

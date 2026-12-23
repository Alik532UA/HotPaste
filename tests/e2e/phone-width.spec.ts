import { expect, test } from '@playwright/test'

/** Вітальний екран був ширший за телефон на 26 px, і сторінка їздила вбік. */
test('вітальний екран вміщується в 360 px', async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 740 })
	await page.goto('/')
	await expect(page.getByTestId('empty-state')).toBeVisible()
	const { left, right } = await page.getByTestId('empty-state-content').evaluate((el) => {
		const box = el.getBoundingClientRect()
		return { left: box.left, right: box.right }
	})
	expect(left).toBeGreaterThanOrEqual(0)
	expect(right).toBeLessThanOrEqual(360)
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
})

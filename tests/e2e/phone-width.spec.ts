import { expect, test } from '@playwright/test'

/** Перевірка reflow (WCAG 1.4.10 / A11Y-REFLOW): вітальний екран без горизонтальної прокрутки на 320 px. */
test('вітальний екран вміщується в 320 px', async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 740 })
	await page.goto('/')
	await expect(page.getByTestId('empty-state')).toBeVisible()
	const { left, right } = await page.getByTestId('empty-state-content').evaluate((el) => {
		const box = el.getBoundingClientRect()
		return { left: box.left, right: box.right }
	})
	expect(left).toBeGreaterThanOrEqual(0)
	expect(right).toBeLessThanOrEqual(320)
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

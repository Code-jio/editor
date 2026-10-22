import { expect, type Page } from '@playwright/test'

export type ImportSourceUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft'

/** Existing geometry fixtures use metres; make that choice through the real UI. */
export async function acceptFixtureUnitsAsMeters(page: Page): Promise<void> {
  await page.addLocatorHandler(
    page.getByRole('dialog', { name: '确认模型单位' }),
    async (dialog) => {
      await dialog.getByLabel('源单位', { exact: true }).selectOption('m')
      await dialog.getByRole('button', { name: '按此单位加载' }).click()
    },
  )
}

export async function confirmImportUnit(
  page: Page,
  fileName: string,
  unit: ImportSourceUnit,
  options: { batch?: boolean, expectedDimensions?: string } = {},
): Promise<void> {
  const dialog = page.getByRole('dialog', { name: '确认模型单位' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.import-unit-dialog__file')).toHaveText(fileName)
  await dialog.getByLabel('源单位', { exact: true }).selectOption(unit)
  if (options.expectedDimensions !== undefined) {
    await expect(dialog.locator('.import-unit-dialog__dimensions strong'))
      .toHaveText(options.expectedDimensions)
  }
  if (options.batch === true) {
    await dialog.getByLabel('此批次其余文件使用相同单位').check()
  }
  await dialog.getByRole('button', { name: '按此单位加载' }).click()
}

import { expect, type Page } from '@playwright/test'
import type { Studio } from './studio'

/** Stands in for Chrome's Translator API, which downloads language packs from Google. */
export async function fakeTranslator(page: Page, state = 'available') {
  await page.addInitScript((availability) => {
    Object.defineProperty(window, 'Translator', { configurable: true, value: {
      availability: async () => availability,
      create: async ({ targetLanguage }: { targetLanguage: string }) => ({
        translate: async (text: string) => targetLanguage + ': ' + text, destroy() {},
      }),
    } })
  }, state)
}
/** Translates every caption through the Translate dialog. */
export async function translate(s: Studio, to: string) {
  await s.click('Translate')
  const dialog = s.dialog('Translate captions')
  await dialog.getByRole('combobox', { name: 'Translate to' }).selectOption(to)
  await s.button('Translate captions', dialog).click()
  await expect(dialog).toBeHidden({ timeout: 60_000 })
}

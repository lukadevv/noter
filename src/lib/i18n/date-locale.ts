/**
 * The locale dates are written in: the app's language, in the user's regional
 * variant when the system has one ("es-AR" for Spanish). Without it, an app in
 * Spanish on an English system would say "Saturday".
 *
 * Kept out of the i18n store so that plain date helpers need no runes. Times of
 * day are left to the system on purpose: 12 or 24 hours is not about language.
 */
let current: string | undefined

export const dateLocale = (): string | undefined => current

export function setDateLocale(language: string): void {
  current = navigator.languages?.find((tag) => tag.split('-')[0] === language) ?? language
}

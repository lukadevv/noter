/**
 * The locale dates are written in: the app's language, in the user's regional
 * variant when the system has one ("es-AR" for Spanish). Without it, an app in
 * Spanish on an English system would say "Saturday".
 *
 * Kept out of the i18n store so that plain date helpers do not pull it in. Times
 * of day are left to the system on purpose: 12 or 24 hours is not about language.
 */
let current = $state<string>()

export const dateLocale = (): string | undefined => current

export function setDateLocale(language: string): void {
  current = navigator.languages?.find((tag) => tag.split('-')[0] === language) ?? language
}

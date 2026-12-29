import { deriveAccentTokens, type Tokens } from './tokens'
import { hexToOklch } from './oklch'
import type { Density, FontChoice } from '$lib/db/repo/settings'

/** Spacing multiplier per density setting; every --space-* token scales by it. */
const DENSITY_SCALE: Record<Density, string> = {
  compact: '0.82',
  cozy: '1',
  comfortable: '1.18',
}

const FONT_STACKS: Record<FontChoice, string> = {
  system: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif',
  sans: 'Inter, "Segoe UI", system-ui, -apple-system, Roboto, sans-serif',
  serif: '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
}

export interface ChromeOptions {
  density: Density
  font: FontChoice
  editorFontSize: number
  radiusScale: number
}

/** Writes colour tokens onto an element as CSS custom properties. */
export function applyTokens(tokens: Tokens, target: HTMLElement = document.documentElement): void {
  for (const [key, value] of Object.entries(tokens)) {
    if (key === 'color-scheme') {
      target.style.colorScheme = value
      // For the few styles that need to know the mode itself rather than a colour.
      target.dataset.mode = value
    } else target.style.setProperty(`--${key}`, value)
  }
}

const folderAccents = new Map<string, string>()

/**
 * The inline style that tints an element with a folder's colour, or none when
 * the folder has no colour of its own.
 *
 * The tint belongs to the element that stands for the folder - its row, its
 * list, its notes - and never to the page: two folders are on screen at once
 * whenever the open note is not in the selected folder, and each keeps its own.
 * Only the accent family changes, so surfaces and text still come from the
 * active theme and contrast stays predictable.
 */
export function folderAccent(color: string | null | undefined, theme: Tokens): string | undefined {
  if (!color) return undefined
  const mode = theme['color-scheme'] === 'light' ? 'light' : 'dark'
  const key = `${mode} ${color}`
  let style = folderAccents.get(key)
  if (style === undefined) {
    const accent = hexToOklch(color)
    style = accent
      ? Object.entries(deriveAccentTokens(accent, mode))
          .map(([name, value]) => `--${name}: ${value}`)
          .join('; ')
      : ''
    folderAccents.set(key, style)
  }
  return style || undefined
}

export function applyChrome(options: ChromeOptions, target: HTMLElement = document.documentElement): void {
  target.style.setProperty('--density', DENSITY_SCALE[options.density])
  target.style.setProperty('--font-ui', FONT_STACKS[options.font])
  target.style.setProperty('--font-mono', FONT_STACKS.mono)
  target.style.setProperty('--editor-font-size', `${options.editorFontSize}px`)
  target.style.setProperty('--radius-scale', String(options.radiusScale))
}

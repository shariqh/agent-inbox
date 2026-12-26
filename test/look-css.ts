// Reads the look tokens the way the stylesheet declares them, for the token check and the
// contrast checks: the light block (`:root`) and the dark block (`:root[data-theme="dark"]`),
// with aliases such as `--app-link: var(--app-text)` followed to the value they stand for.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')

export const readRepo = (path: string): string => readFileSync(resolve(ROOT, path), 'utf8')

export interface LookToken {
  light: string
  dark: string
  vars: string[]
  appOnly?: boolean
  /** The branch that deletes this token with its last use; until then it is an alias or keeps an earlier value. */
  leaving?: string
}

/** The frozen set marketing/index.html follows: it does not change with the app's look. */
export interface LandingPage {
  about: string
  colours: Record<string, string>
  tokens: Record<string, { light: string; dark: string }>
  displayType: Record<string, string>
  corners: Record<string, number>
  spacing: Record<string, number>
  type: Record<string, number>
}

/** A scale section (corners, spacing, type): px numbers by name, an `about` line, and a `leaving` map of the names on their way out. */
export type Scale = Record<string, number | string | Record<string, string>>

/** The name and value of every step in a scale, leaving the `about` line and the `leaving` map out. */
export function scaleEntries(section: Scale): [string, number | string][] {
  return Object.entries(section).filter((entry): entry is [string, number | string] => entry[0] !== 'about' && entry[0] !== 'leaving')
}

export interface LookFile {
  tokens: Record<string, LookToken>
  windowColours: { electronBackground: string; offlinePage: Record<string, string> }
  corners: Scale
  spacing: Scale
  type: Scale
  motion: Record<string, number | string>
  layout: Record<string, number | string>
  landingPage: LandingPage
}

export const readLookFile = (): LookFile => JSON.parse(readRepo('design/look-tokens.json')) as LookFile

export const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))

/** The declarations of the first rule whose selector is exactly `selector`. */
export function declarations(css: string, selector: string): Record<string, string> {
  const clean = stripComments(css)
  const start = clean.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`missing ${selector}`)
  const open = clean.indexOf('{', start)
  const body = clean.slice(open + 1, clean.indexOf('\n}', open))
  const out: Record<string, string> = {}
  for (const match of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[match[1]!] = match[2]!.trim()
  return out
}

export const LIGHT_SELECTOR = ':root'
export const DARK_SELECTOR = ':root[data-theme="dark"]'

/** A custom property's value in an appearance, following `var(--x)` aliases; the dark block falls back to the light one. */
export function resolveVar(blocks: { light: Record<string, string>; dark: Record<string, string> }, appearance: 'light' | 'dark', name: string): string {
  const seen = new Set<string>()
  let key = name
  for (;;) {
    if (seen.has(key)) throw new Error(`alias loop at ${key}`)
    seen.add(key)
    const value = (appearance === 'dark' ? blocks.dark[key] : undefined) ?? blocks.light[key]
    if (value === undefined) throw new Error(`${key} is not declared`)
    const alias = value.match(/^var\((--[\w-]+)\)$/)
    if (!alias) return value
    key = alias[1]!
  }
}

export const normalise = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ')

export function lookBlocks(css: string): { light: Record<string, string>; dark: Record<string, string> } {
  return { light: declarations(css, LIGHT_SELECTOR), dark: declarations(css, DARK_SELECTOR) }
}

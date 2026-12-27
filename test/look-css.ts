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

// The rule reader: the rules of a stylesheet read as text, for the checks jsdom cannot make (it never
// resolves var() and never matches @media). Pass it a sheet with its comments stripped.

export const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The index of the `}` that closes the `{` at `open`. */
function closeOf(source: string, open: number): number {
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return i
  }
  throw new Error(`no closing brace for the one at ${open}`)
}

type Block = { head: string; body: string; start: number; end: number }

/** The blocks found directly in `source` (rules and at-rule blocks, not what they hold), in order. */
export function blocks(source: string): Block[] {
  const out: Block[] = []
  let at = 0
  for (let open = source.indexOf('{', at); open >= 0; open = source.indexOf('{', at)) {
    // a statement before the brace (an `@import ...;`) is not part of the head
    let start = Math.max(at, source.lastIndexOf(';', open) + 1)
    while (start < open && /\s/.test(source[start]!)) start++
    const close = closeOf(source, open)
    out.push({ head: collapse(source.slice(start, open)), body: source.slice(open + 1, close), start, end: close + 1 })
    at = close + 1
  }
  return out
}

/** The text inside the first at-rule block, at any depth, whose head, whitespace collapsed, equals `head`. */
export function blockBody(source: string, head: string): string {
  for (const block of blocks(source)) {
    if (!block.head.startsWith('@')) continue
    if (block.head === head) return block.body
    const inner = blockBody(block.body, head)
    if (inner) return inner
  }
  return ''
}

/** `source` with every @media and @container block cut out: the top-level rules only. */
export function topLevel(source: string): string {
  return blocks(source)
    .filter((block) => /^@(media|container)\b/.test(block.head))
    .reverse()
    .reduce((sheet, block) => sheet.slice(0, block.start) + sheet.slice(block.end), source)
}

/** The body, trimmed, of the last rule directly in `sheet` (not inside a nested at-rule) whose selector list is `selector`; '' when none. */
export function rule(sheet: string, selector: string): string {
  const found = blocks(sheet).filter((block) => block.head === collapse(selector))
  return found.at(-1)?.body.trim() ?? ''
}

/** Every rule at any depth, with its selector list whitespace collapsed and its body trimmed. */
export function allRules(source: string): { selector: string; body: string }[] {
  return blocks(source).flatMap((block) => (block.head.startsWith('@')
    ? allRules(block.body)
    : [{ selector: block.head, body: block.body.trim() }]))
}

/** Splits a selector list at the commas that sit outside every ( ) and [ ]. */
export function splitSelectors(list: string): string[] {
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < list.length; i++) {
    const ch = list[i]!
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    else if (ch === ',' && depth === 0) {
      parts.push(list.slice(from, i))
      from = i + 1
    }
  }
  parts.push(list.slice(from))
  return parts.map((part) => part.trim()).filter(Boolean)
}

/**
 * The selectors, unique and sorted, of every rule whose body reads `var(<name>)` for one of `names`.
 * The two token blocks (`:root` and the dark one, by exact selector) and keyframe steps are not rules
 * that read a colour, so they are left out; any other selector starting with `:root` is kept.
 */
export function readersOf(source: string, names: string[]): string[] {
  const reads = names.map((name) => `var(${name})`)
  const found = new Set<string>()
  for (const { selector, body } of allRules(source)) {
    if (selector === LIGHT_SELECTOR || selector === DARK_SELECTOR) continue
    if (/^(from|to|\d+(\.\d+)?%)(\s*,\s*(from|to|\d+(\.\d+)?%))*$/.test(selector)) continue
    if (!reads.some((read) => body.includes(read))) continue
    for (const one of splitSelectors(selector)) found.add(one)
  }
  return [...found].sort()
}

// The token check: design/look-tokens.json is the Bundle suite's look for this app, and public/style.css
// (plus the two files that cannot read it) must carry exactly those values. Change a value in one place and
// this fails until the other agrees. test/look-stray.test.ts is the other half: no colour outside the tokens.
import { describe, expect, it } from 'vitest'
import { FAMILIES } from '../scripts/look-proof/measure.mjs'
import {
  DARK_SELECTOR, LIGHT_SELECTOR, declarations, lookBlocks, normalise, readLookFile, readRepo, resolveVar,
  scaleEntries, stripComments, type LookFile,
} from './look-css.js'

const look = readLookFile()
const css = readRepo('public/style.css')
const blocks = lookBlocks(css)
const APPEARANCES = ['light', 'dark'] as const

const px = (value: number | string): string => (typeof value === 'number' ? `${value}px` : value)

/** The first `--name: value;` anywhere in the stylesheet, for layout sizes that live in their own rule. */
function firstDeclaration(name: string): string | undefined {
  return stripComments(css).match(new RegExp(`(?:^|[\\s{;])--${name}:\\s*([^;]+);`))?.[1]?.trim()
}

/** The roles the Bundle suite shares; every other token that is not leaving is this app's own (appOnly). */
const SUITE_ROLES = ['page', 'card', 'inset', 'hairline', 'ink', 'ink2', 'ink3', 'accent', 'green', 'red', 'onPrimary']

/** Each colour role's light and dark value and the --app-* names it drives, as the design gives them. */
const ROLE_VALUES: Record<string, { light: string; dark: string; vars: string[] }> = {
  page: { light: '#EFEFEF', dark: '#0A0A0A', vars: ['app-bg'] },
  card: { light: '#FFFFFF', dark: '#1A1A1A', vars: ['app-surface'] },
  inset: { light: '#F2F2F2', dark: '#2A2A2A', vars: ['app-inset'] },
  fieldFill: { light: '#F6F6F6', dark: '#0E0E0F', vars: ['app-field'] },
  raise: { light: '#EBEBEB', dark: '#2D2D2D', vars: ['app-raise'] },
  hover: { light: '#E6E6E6', dark: '#303030', vars: ['app-hover'] },
  hairline: { light: '#E4E4E4', dark: '#2A2A2A', vars: ['app-border'] },
  line2: { light: '#E8E8E8', dark: '#383838', vars: ['app-line2'] },
  edge: { light: '#858585', dark: '#77777A', vars: ['app-edge'] },
  fieldEdge: { light: '#8A8A8A', dark: '#666669', vars: ['app-field-edge'] },
  ink: { light: '#1B1B1B', dark: '#F1F1F1', vars: ['app-text', 'app-focus', 'app-link'] },
  ink2: { light: '#525252', dark: '#B4B4B4', vars: ['app-muted'] },
  ink3: { light: '#676767', dark: '#989898', vars: ['app-text-soft'] },
  figureUnit: { light: '#707070', dark: '#8A8A8A', vars: ['app-figure-unit'] },
  primary: { light: '#1B1B1B', dark: '#F1F1F1', vars: ['app-primary'] },
  onPrimary: { light: '#FFFFFF', dark: '#181818', vars: ['app-on-primary'] },
  toolClaudeCode: { light: '#1B1B1B', dark: '#F1F1F1', vars: ['app-tool-cc'] },
  toolCopilot: { light: '#525252', dark: '#989898', vars: ['app-tool-cp'] },
  toolOpenCode: { light: '#858585', dark: '#6E6E71', vars: ['app-tool-oc'] },
  tileRec: { light: '#FFFFFF', dark: '#3A3A3A', vars: ['app-tile-rec'] },
  tileRecHover: { light: '#FAFAFA', dark: '#404040', vars: ['app-tile-rec-hover'] },
  tileRecEdge: { light: '#C2C2C2', dark: '#4A4A4A', vars: ['app-tile-rec-edge'] },
  tile: { light: '#F2F2F2', dark: '#2A2A2A', vars: ['app-tile'] },
  tileHover: { light: '#EBEBEB', dark: '#303030', vars: ['app-tile-hover'] },
  tileEdge: { light: '#C4C4C4', dark: '#444444', vars: ['app-tile-edge'] },
  stepAnswer: { light: '#E8E8E8', dark: '#303033', vars: ['app-step-answer'] },
  stepAnswerHover: { light: '#E2E2E2', dark: '#363639', vars: ['app-step-answer-hover'] },
  stepAnswerRec: { light: '#FFFFFF', dark: '#414144', vars: ['app-step-answer-rec'] },
  stepAnswerRecHover: { light: '#FAFAFA', dark: '#454548', vars: ['app-step-answer-rec-hover'] },
  launcherPanel: { light: 'rgba(247,247,247,.80)', dark: 'rgba(30,30,30,.74)', vars: ['app-launcher-panel'] },
  launcherTile: { light: '#E8E8E8', dark: '#262626', vars: ['app-launcher-tile'] },
  launcherTileHover: { light: '#E2E2E2', dark: '#2E2E2E', vars: ['app-launcher-tile-hover'] },
  launcherChosen: { light: '#FFFFFF', dark: '#FFFFFF', vars: ['app-launcher-chosen'] },
  launcherChosenInk: { light: '#141414', dark: '#141414', vars: ['app-launcher-chosen-ink'] },
  launcherChosenSub: { light: '#555555', dark: '#555555', vars: ['app-launcher-chosen-sub'] },
  launcherRow: { light: '#FFFFFF', dark: '#2C2C2C', vars: ['app-launcher-row'] },
  resultIcon: { light: '#FFFFFF', dark: '#262626', vars: ['app-result-icon'] },
  countFill: { light: '#FFFFFF', dark: '#2D2D2D', vars: ['app-count'] },
  quiet: { light: '#DEDEDE', dark: '#2A2A2A', vars: ['app-quiet'] },
  quietHover: { light: '#D6D6D6', dark: '#303030', vars: ['app-quiet-hover'] },
  scrim: { light: 'rgba(0,0,0,.14)', dark: 'rgba(0,0,0,.55)', vars: ['app-scrim'] },
  shade: { light: 'rgba(0,0,0,.14)', dark: 'rgba(0,0,0,.55)', vars: ['app-shade'] },
  accentMark: { light: '#D0507F', dark: '#EB84BB', vars: ['app-accent-mark'] },
  accent: { light: '#A63864', dark: '#EB84BB', vars: ['app-accent', 'app-attention'] },
  accentSoft: { light: '#FCDFE9', dark: '#4F253C', vars: ['app-accent-soft'] },
  green: { light: '#4D9351', dark: '#7BC27E', vars: ['app-success'] },
  greenSoft: { light: '#DBF3DB', dark: '#1B381C', vars: ['app-success-soft'] },
  red: { light: '#A91610', dark: '#F55F5E', vars: ['app-danger'] },
  onMark: { light: '#0C0C0D', dark: '#0C0C0D', vars: ['app-on-mark'] },
  slot1: { light: '#008F90', dark: '#2CC5C5', vars: ['app-p1'] },
  slot2: { light: '#C56604', dark: '#E49C59', vars: ['app-p2'] },
  slot3: { light: '#4C82C6', dark: '#79B1F9', vars: ['app-p3'] },
  slot4: { light: '#A27E00', dark: '#EACB6C', vars: ['app-p4'] },
  slot5: { light: '#00608B', dark: '#A3E0EF', vars: ['app-p5'] },
  slot6: { light: '#90643C', dark: '#F9DEC2', vars: ['app-p6'] },
  slotStone: { light: '#626262', dark: '#828282', vars: ['app-p-stone'] },
  slot1Letter: { light: '#0C0C0D', dark: '#0C0C0D', vars: ['app-p1-letter'] },
  slot2Letter: { light: '#0C0C0D', dark: '#0C0C0D', vars: ['app-p2-letter'] },
  slot3Letter: { light: '#0C0C0D', dark: '#0C0C0D', vars: ['app-p3-letter'] },
  slot4Letter: { light: '#0C0C0D', dark: '#0C0C0D', vars: ['app-p4-letter'] },
  slot5Letter: { light: '#FFFFFF', dark: '#0C0C0D', vars: ['app-p5-letter'] },
  slot6Letter: { light: '#FFFFFF', dark: '#0C0C0D', vars: ['app-p6-letter'] },
  slotStoneLetter: { light: '#FFFFFF', dark: '#0C0C0D', vars: ['app-p-stone-letter'] },
  slot1Band: { light: '#D4F6F6', dark: '#173837', vars: ['app-p1-band'] },
  slot2Band: { light: '#FFE6CE', dark: '#402D1D', vars: ['app-p2-band'] },
  slot3Band: { light: '#DCF1FF', dark: '#243345', vars: ['app-p3-band'] },
  slot4Band: { light: '#FAEECE', dark: '#443C24', vars: ['app-p4-band'] },
  slot5Band: { light: '#C3E7FF', dark: '#324245', vars: ['app-p5-band'] },
  slot6Band: { light: '#EDDACA', dark: '#49423B', vars: ['app-p6-band'] },
  slotStoneBand: { light: '#EEEEEE', dark: '#232323', vars: ['app-p-stone-band'] },
}

/** Each material token (shadows, rims, key caps, shine and drawn marks): light and dark value and the --app-* names it drives. */
const MATERIAL_VALUES: Record<string, { light: string; dark: string; vars: string[] }> = {
  float: { light: '0 32px 80px -20px rgba(0,0,0,.30), 0 10px 24px -12px rgba(0,0,0,.16)', dark: '0 32px 80px -16px rgba(0,0,0,.85), 0 12px 28px -12px rgba(0,0,0,.6)', vars: ['app-float'] },
  floatSm: { light: '0 16px 36px -12px rgba(0,0,0,.26)', dark: '0 18px 40px -12px rgba(0,0,0,.8)', vars: ['app-float-sm'] },
  rim: { light: 'inset 0 0 0 1px rgba(0,0,0,.06)', dark: 'inset 0 1px 0 rgba(255,255,255,.08), inset 0 0 0 1px rgba(255,255,255,.06)', vars: ['app-rim'] },
  cardRing: { light: 'inset 0 0 0 1px rgba(0,0,0,.045)', dark: 'none', vars: ['app-card-ring'] },
  sheetShadow: { light: 'inset 1px 0 0 var(--app-border), -28px 0 64px -24px rgba(0,0,0,.22)', dark: 'inset 1px 0 0 var(--app-border), -28px 0 64px -24px rgba(0,0,0,.7)', vars: ['app-sheet-shadow'] },
  railCurrent: { light: '#FFFFFF', dark: '#2A2A2A', vars: ['app-rail-current'] },
  railCurrentShadow: { light: '0 3px 8px -3px rgba(0,0,0,.22)', dark: 'inset 0 1px 0 rgba(255,255,255,.07), 0 4px 10px -4px rgba(0,0,0,.8)', vars: ['app-rail-current-shadow'] },
  railHover: { light: '#F6F6F6', dark: '#2D2D2D', vars: ['app-rail-hover'] },
  switchTrack: { light: '#DEDEDE', dark: '#1A1A1A', vars: ['app-switch-track'] },
  switchChosen: { light: '#FFFFFF', dark: '#2A2A2A', vars: ['app-switch-chosen'] },
  switchChosenCard: { light: '#FFFFFF', dark: '#3C3C3C', vars: ['app-switch-chosen-card'] },
  switchChosenShadow: { light: '0 2px 6px -2px rgba(0,0,0,.22)', dark: 'inset 0 1px 0 rgba(255,255,255,.07), 0 2px 6px -2px rgba(0,0,0,.6)', vars: ['app-switch-chosen-shadow'] },
  rowSelected: { light: '#FFFFFF', dark: '#2A2A2A', vars: ['app-row-selected'] },
  rowSelectedShadow: { light: '0 1px 2px rgba(0,0,0,.06)', dark: 'none', vars: ['app-row-selected-shadow'] },
  rowHover: { light: '#F8F8F8', dark: '#1A1A1A', vars: ['app-row-hover'] },
  logoShine: { light: 'linear-gradient(180deg, rgba(255,255,255,.34), rgba(255,255,255,.08) 50%, rgba(0,0,0,.06))', dark: 'linear-gradient(180deg, rgba(255,255,255,.34), rgba(255,255,255,.08) 50%, rgba(0,0,0,.06))', vars: ['app-logo-shine'] },
  logoShadow: { light: 'inset 0 1px 0 rgba(255,255,255,.45), inset 0 -1px 0 rgba(0,0,0,.14), 0 1px 0 rgba(0,0,0,.1), 0 5px 10px -5px rgba(0,0,0,.35)', dark: 'inset 0 1px 0 rgba(255,255,255,.45), inset 0 -1px 0 rgba(0,0,0,.18), 0 2px 0 rgba(0,0,0,.35), 0 6px 14px -6px rgba(0,0,0,.7)', vars: ['app-logo-shadow'] },
  badgeShine: { light: 'linear-gradient(180deg, rgba(255,255,255,.38), rgba(255,255,255,0) 70%)', dark: 'linear-gradient(180deg, rgba(255,255,255,.38), rgba(255,255,255,0) 70%)', vars: ['app-badge-shine'] },
  badgeShadow: { light: '0 0 0 2px var(--app-bg), inset 0 1px 0 rgba(255,255,255,.45), 0 2px 4px rgba(0,0,0,.18)', dark: '0 0 0 2px var(--app-bg), inset 0 1px 0 rgba(255,255,255,.45), 0 3px 6px 1px rgba(0,0,0,.5)', vars: ['app-badge-shadow'] },
  keyFill: { light: 'linear-gradient(180deg, #FFFFFF 0%, #FBFBFB 50%, #EFEFEF 100%)', dark: 'linear-gradient(180deg, rgba(255,255,255,.20) 0%, rgba(255,255,255,.09) 48%, rgba(255,255,255,.06) 100%)', vars: ['app-key'] },
  keyShadow: { light: 'inset 0 1px 0 #FFFFFF, inset 0 0 0 1px rgba(0,0,0,.10), inset 0 -2px 0 rgba(0,0,0,.06), 0 2px 0 rgba(0,0,0,.07), 0 5px 10px -4px rgba(0,0,0,.22)', dark: 'inset 0 1px 0 rgba(255,255,255,.30), inset 0 0 0 1px rgba(255,255,255,.08), inset 0 -2px 0 rgba(0,0,0,.22), 0 2px 0 rgba(0,0,0,.55), 0 6px 12px -4px rgba(0,0,0,.7)', vars: ['app-key-shadow'] },
  keyRecFill: { light: 'linear-gradient(180deg, #4A4A4A 0%, #262626 46%, #141414 100%)', dark: 'linear-gradient(180deg, #FFFFFF 0%, #F4F4F4 46%, #DCDCDC 100%)', vars: ['app-key-rec'] },
  keyRecInk: { light: '#FFFFFF', dark: '#141414', vars: ['app-key-rec-ink'] },
  keyRecShadow: { light: 'inset 0 1px 0 rgba(255,255,255,.28), inset 0 -2px 0 rgba(0,0,0,.3), 0 2px 0 rgba(0,0,0,.18), 0 8px 16px -6px rgba(0,0,0,.45)', dark: 'inset 0 1px 0 #FFFFFF, inset 0 -2px 0 rgba(0,0,0,.16), 0 2px 0 rgba(0,0,0,.6), 0 8px 18px -6px rgba(0,0,0,.85)', vars: ['app-key-rec-shadow'] },
  hintFill: { light: 'linear-gradient(#FFFFFF, #F2F2F2)', dark: 'linear-gradient(rgba(255,255,255,.14), rgba(255,255,255,.06))', vars: ['app-hint'] },
  hintInk: { light: '#525252', dark: '#D0D0D0', vars: ['app-hint-ink'] },
  hintShadow: { light: 'inset 0 0 0 1px rgba(0,0,0,.10), inset 0 -1px 0 rgba(0,0,0,.06), 0 1px 0 rgba(0,0,0,.06), 0 3px 5px -2px rgba(0,0,0,.16)', dark: 'inset 0 1px 0 rgba(255,255,255,.22), inset 0 0 0 1px rgba(255,255,255,.06), 0 1px 0 rgba(0,0,0,.7), 0 3px 6px -2px rgba(0,0,0,.6)', vars: ['app-hint-shadow'] },
  tileRecShadow: { light: '0 0 0 1px rgba(0,0,0,.07), 0 6px 16px -8px rgba(0,0,0,.22)', dark: 'inset 0 1px 0 rgba(255,255,255,.06)', vars: ['app-tile-rec-shadow'] },
  scrimFilter: { light: 'blur(18px) saturate(.25)', dark: 'blur(18px) saturate(.25)', vars: ['app-scrim-filter'] },
  launcherTileShadow: { light: '0 8px 18px -12px rgba(0,0,0,.35)', dark: '0 10px 22px -12px rgba(0,0,0,.9), inset 0 1px 0 rgba(255,255,255,.05)', vars: ['app-launcher-tile-shadow'] },
  launcherChosenShadow: { light: '0 16px 30px -12px rgba(0,0,0,.32), 0 3px 8px -3px rgba(0,0,0,.12)', dark: '0 18px 34px -12px rgba(0,0,0,.9), 0 4px 10px -4px rgba(0,0,0,.6)', vars: ['app-launcher-chosen-shadow'] },
  resultIconShadow: { light: '0 0 0 1px rgba(0,0,0,.05), 0 3px 8px -4px rgba(0,0,0,.25)', dark: 'inset 0 1px 0 rgba(255,255,255,.07), 0 4px 10px -5px rgba(0,0,0,.8)', vars: ['app-result-icon-shadow'] },
  launcherRowShadow: { light: '0 10px 22px -12px rgba(0,0,0,.3), 0 0 0 1px rgba(0,0,0,.04)', dark: 'inset 0 1px 0 rgba(255,255,255,.05), 0 10px 22px -12px rgba(0,0,0,.9)', vars: ['app-launcher-row-shadow'] },
  hatch: { light: 'repeating-linear-gradient(-45deg, color-mix(in srgb, var(--app-text-soft) 34%, transparent) 0 1.5px, transparent 1.5px 5px)', dark: 'repeating-linear-gradient(-45deg, color-mix(in srgb, var(--app-text-soft) 40%, transparent) 0 1.5px, transparent 1.5px 5px)', vars: ['app-hatch'] },
  needsDot: { light: 'radial-gradient(circle, var(--app-surface) 1.7px, transparent 1.8px) center / 100% 100% no-repeat', dark: 'radial-gradient(circle, var(--app-surface) 1.7px, transparent 1.8px) center / 100% 100% no-repeat', vars: ['app-needs-dot'] },
  partly: { light: 'repeating-linear-gradient(135deg, var(--app-success) 0 3px, color-mix(in srgb, var(--app-success) 22%, var(--app-surface)) 3px 6px)', dark: 'repeating-linear-gradient(135deg, var(--app-success) 0 3px, color-mix(in srgb, var(--app-success) 22%, var(--app-surface)) 3px 6px)', vars: ['app-partly'] },
  half: { light: 'linear-gradient(90deg, var(--app-success) 50%, transparent 50%)', dark: 'linear-gradient(90deg, var(--app-success) 50%, transparent 50%)', vars: ['app-half'] },
  missingDots: { light: 'radial-gradient(circle, var(--app-danger) 1.1px, transparent 1.2px) 0 50% / 4px 4px repeat-x', dark: 'radial-gradient(circle, var(--app-danger) 1.1px, transparent 1.2px) 0 50% / 4px 4px repeat-x', vars: ['app-missing-dots'] },
  naLine: { light: 'linear-gradient(var(--app-edge), var(--app-edge)) center / 100% 1.5px no-repeat', dark: 'linear-gradient(var(--app-edge), var(--app-edge)) center / 100% 1.5px no-repeat', vars: ['app-na-line'] },
}

/** Every name on its way out (`tokens.<key>`, later `<section>.<key>`), with the branch that deletes it. */
const LEAVING: Record<string, string> = {
  'tokens.elevated': 'look/1-cards',
  'tokens.soft': 'look/1-cards',
  'tokens.codeBorder': 'look/1-cards',
  'tokens.borderStrong': 'look/1-plan-marks',
  'tokens.outcome': 'look/1-green',
  'tokens.cellOutline': 'look/1-buttons',
  'tokens.amber': 'look/1-amber',
  'tokens.agent': 'look/1-amber',
  'tokens.shadow': 'look/1-floats',
  'tokens.shadowPopover': 'look/1-floats',
  'tokens.shadowOverlay': 'look/1-floats',
  'corners.card': 'look/1-corners',
  'corners.window': 'look/1-corners',
  'type.tag': 'look/1-sizes',
  'type.lane': 'look/1-sizes',
}

/** Each leaving token's light and dark value and the --app-* names it drives, as they stand on this branch. */
const LEAVING_VALUES: Record<string, { light: string; dark: string; vars: string[] }> = {
  elevated: { light: '#F2F2F2', dark: '#2A2A2A', vars: ['app-elevated'] },
  soft: { light: '#F2F2F2', dark: '#2A2A2A', vars: ['app-soft'] },
  codeBorder: { light: '#858585', dark: '#77777A', vars: ['app-code-border'] },
  borderStrong: { light: '#858585', dark: '#77777A', vars: ['app-border-strong'] },
  outcome: { light: '#4D9351', dark: '#7BC27E', vars: ['app-outcome'] },
  cellOutline: { light: '#A5A5A5', dark: '#888888', vars: ['app-outline'] },
  amber: { light: '#8A5300', dark: '#F0B44C', vars: ['app-warning', 'app-plan'] },
  agent: { light: '#07766A', dark: '#38D6C0', vars: ['app-agent'] },
  shadow: { light: '0 1px 2px rgba(0,0,0,.12)', dark: '0 1px 2px rgba(0,0,0,.36)', vars: ['app-shadow'] },
  shadowPopover: { light: '0 12px 30px rgba(0,0,0,.14)', dark: '0 12px 30px rgba(0,0,0,.40)', vars: ['app-shadow-popover'] },
  shadowOverlay: { light: '0 24px 70px rgba(0,0,0,.30)', dark: '0 24px 70px rgba(0,0,0,.56)', vars: ['app-shadow-overlay'] },
}

/** The leaving names the light block writes as an alias of the role that replaces them; the dark block omits them. */
const ALIASES: Record<string, string> = {
  '--app-elevated': 'var(--app-inset)',
  '--app-soft': 'var(--app-inset)',
  '--app-code-border': 'var(--app-edge)',
  '--app-border-strong': 'var(--app-edge)',
  '--app-outcome': 'var(--app-success)',
}

/** `tokens.<key>` to the branch named in its `leaving` mark, and `<section>.<key>` for each entry of the `leaving` map a scale holds. */
function leavingMarks(file: LookFile): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, token] of Object.entries(file.tokens)) if (token.leaving) out[`tokens.${key}`] = token.leaving
  for (const section of ['corners', 'spacing', 'type'] as const) {
    for (const value of Object.values(file[section])) {
      if (typeof value === 'object' && value !== null) {
        for (const [key, branch] of Object.entries(value)) out[`${section}.${key}`] = branch
      }
    }
  }
  return out
}

describe('design/look-tokens.json matches public/style.css', () => {
  it('has the two appearances and the suite sections', () => {
    expect(look).toMatchObject({ appearances: ['light', 'dark'] })
    for (const section of ['tokens', 'windowColours', 'corners', 'spacing', 'type', 'motion', 'layout']) {
      expect(look, section).toHaveProperty(section)
    }
  })

  it('carries every colour role in light and dark, with this app’s own roles marked', () => {
    for (const role of SUITE_ROLES) {
      expect(look.tokens[role], role).toBeDefined()
      expect(look.tokens[role]!.appOnly, role).toBeUndefined()
    }
    for (const [name, token] of Object.entries(look.tokens)) {
      expect(token.light, `${name} light`).toBeTruthy()
      expect(token.dark, `${name} dark`).toBeTruthy()
      expect(token.vars.length, `${name} vars`).toBeGreaterThan(0)
      if (SUITE_ROLES.includes(name) || `tokens.${name}` in LEAVING) continue
      expect(token.appOnly, name).toBe(true)
    }
  })

  it('pins every colour role to the design’s values', () => {
    for (const [key, want] of Object.entries(ROLE_VALUES)) {
      expect({ light: look.tokens[key]?.light, dark: look.tokens[key]?.dark, vars: look.tokens[key]?.vars }, key).toEqual(want)
    }
  })

  it('pins every material to the specification', () => {
    expect(Object.keys(MATERIAL_VALUES)).toHaveLength(39)
    for (const [key, want] of Object.entries(MATERIAL_VALUES)) {
      expect({ light: look.tokens[key]?.light, dark: look.tokens[key]?.dark, vars: look.tokens[key]?.vars }, key).toEqual(want)
      expect(look.tokens[key]?.appOnly, key).toBe(true)
    }
  })

  it('pins every leaving token to the value it has today', () => {
    const names = Object.keys(LEAVING).filter((key) => key.startsWith('tokens.')).map((key) => key.slice('tokens.'.length))
    expect(Object.keys(LEAVING_VALUES).sort()).toEqual(names.sort())
    for (const [key, want] of Object.entries(LEAVING_VALUES)) {
      expect({ light: look.tokens[key]?.light, dark: look.tokens[key]?.dark, vars: look.tokens[key]?.vars }, key).toEqual(want)
    }
  })

  it('writes every hex colour in the two token blocks in lower case', () => {
    for (const [selector, body] of [[LIGHT_SELECTOR, blocks.light], [DARK_SELECTOR, blocks.dark]] as const) {
      for (const [name, value] of Object.entries(body)) {
        for (const match of value.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
          expect(match[0], `${name} in ${selector}`).toBe(match[0].toLowerCase())
        }
      }
    }
  })

  it('pins every token', () => {
    for (const key of Object.keys(look.tokens)) {
      const known = key in ROLE_VALUES || key in MATERIAL_VALUES || key in LEAVING_VALUES
      expect(known, `${key} is not pinned in ROLE_VALUES, MATERIAL_VALUES or LEAVING_VALUES`).toBe(true)
    }
  })

  it('pins the owner’s light slot colours, letters and bands', () => {
    expect(look.tokens.slot4!.light).toBe('#A27E00')
    expect(look.tokens.slot5!.light).toBe('#00608B')
    expect(look.tokens.slot6!.light).toBe('#90643C')
    expect(look.tokens.slotStone!.light).toBe('#626262')
    for (const key of ['slot1Letter', 'slot2Letter', 'slot3Letter', 'slot4Letter']) {
      expect({ light: look.tokens[key]?.light, dark: look.tokens[key]?.dark }, key).toEqual({ light: '#0C0C0D', dark: '#0C0C0D' })
    }
    for (const key of ['slot5Letter', 'slot6Letter', 'slotStoneLetter']) {
      expect({ light: look.tokens[key]?.light, dark: look.tokens[key]?.dark }, key).toEqual({ light: '#FFFFFF', dark: '#0C0C0D' })
    }
    expect(look.tokens.slot4Band!.light).toBe('#FAEECE')
    expect(look.tokens.slot5Band!.light).toBe('#C3E7FF')
    expect(look.tokens.slot6Band!.light).toBe('#EDDACA')
    expect(look.tokens.slotStoneBand!.light).toBe('#EEEEEE')

    expect(blocks.light['--app-p4']).toBe('#a27e00')
    expect(blocks.light['--app-p5']).toBe('#00608b')
    expect(blocks.light['--app-p6']).toBe('#90643c')
    expect(blocks.light['--app-p-stone']).toBe('#626262')
    for (const name of ['--app-p1-letter', '--app-p2-letter', '--app-p3-letter', '--app-p4-letter']) {
      expect(blocks.light[name], name).toBe('#0c0c0d')
      expect(blocks.dark[name], `${name} in the dark block`).toBeUndefined()
    }
    for (const name of ['--app-p5-letter', '--app-p6-letter', '--app-p-stone-letter']) {
      expect(blocks.light[name], name).toBe('#ffffff')
      expect(blocks.dark[name], `${name} in the dark block`).toBe('#0c0c0d')
    }
    expect(blocks.light['--app-p4-band']).toBe('#faeece')
    expect(blocks.light['--app-p5-band']).toBe('#c3e7ff')
    expect(blocks.light['--app-p6-band']).toBe('#eddaca')
    expect(blocks.light['--app-p-stone-band']).toBe('#eeeeee')
  })

  it('names every key the proof tool’s colour families read', () => {
    for (const key of Object.values(FAMILIES).flat()) expect(look.tokens[key], key).toBeDefined()
  })

  it('agrees with the proof tool’s fixture on every family colour', () => {
    const fixture = JSON.parse(readRepo('test/fixtures/look-proof-tokens.json')) as LookFile
    expect(Object.keys(fixture.tokens)).toEqual(expect.arrayContaining(Object.values(FAMILIES).flat()))
    for (const [key, want] of Object.entries(fixture.tokens)) {
      expect({ light: look.tokens[key]?.light, dark: look.tokens[key]?.dark }, key).toEqual({ light: want.light, dark: want.dark })
    }
  })

  it('marks exactly the LEAVING names, each with the branch that deletes it', () => {
    expect(leavingMarks(look)).toEqual(LEAVING)
  })

  it('writes each leaving alias as var() of the role it stands for', () => {
    for (const [name, value] of Object.entries(ALIASES)) {
      expect(blocks.light[name], name).toBe(value)
      expect(blocks.dark[name], `${name} in the dark block`).toBeUndefined()
    }
  })

  it('rewrites the three leaving shadows as rgba at today’s strengths', () => {
    expect(look.tokens.shadow).toMatchObject({ light: '0 1px 2px rgba(0,0,0,.12)', dark: '0 1px 2px rgba(0,0,0,.36)' })
    expect(look.tokens.shadowPopover).toMatchObject({ light: '0 12px 30px rgba(0,0,0,.14)', dark: '0 12px 30px rgba(0,0,0,.40)' })
    expect(look.tokens.shadowOverlay).toMatchObject({ light: '0 24px 70px rgba(0,0,0,.30)', dark: '0 24px 70px rgba(0,0,0,.56)' })
  })

  it('every --app-* variable the stylesheet reads is declared in a token block', () => {
    const read = new Set([...stripComments(css).matchAll(/var\((--app-[\w-]+)/g)].map((match) => match[1]!))
    for (const name of read) expect(name in blocks.light || name in blocks.dark, `${name} is read but not declared`).toBe(true)
  })

  it('the tabs mask reads ink, an opaque colour', () => {
    expect(css.split('linear-gradient(to right, var(--app-text) calc(100% - 28px), transparent)').length - 1).toBe(2)
    for (const [declaration] of css.matchAll(/mask-image:[^;]*/g)) {
      expect(declaration).not.toContain('--app-shade')
      expect(declaration).not.toContain('--app-scrim')
    }
  })

  it('has every colour variable the JSON names, with the same value in both appearances', () => {
    for (const [role, token] of Object.entries(look.tokens)) {
      for (const name of token.vars) {
        for (const appearance of APPEARANCES) {
          const declared = resolveVar(blocks, appearance, `--${name}`)
          expect(normalise(declared), `--${name} (${role}, ${appearance})`).toBe(normalise(token[appearance]))
        }
      }
    }
  })

  it('declares no colour variable the JSON does not name', () => {
    const named = new Set(Object.values(look.tokens).flatMap((token) => token.vars.map((name) => `--${name}`)))
    const declaredColours = [...Object.keys(blocks.light), ...Object.keys(blocks.dark)]
      .filter((name) => name.startsWith('--app-'))
    for (const name of new Set(declaredColours)) expect(named.has(name), `${name} is not in design/look-tokens.json`).toBe(true)
  })

  it('has the corners, spacing, type and motion tokens, and no others', () => {
    for (const [section, prefix] of [['corners', '--radius-'], ['spacing', '--sp-'], ['type', '--fs-'], ['motion', '--motion-']] as const) {
      const expected = Object.fromEntries(scaleEntries(look[section]).map(([name, value]) => [`${prefix}${name}`, px(value)]))
      const declared = Object.fromEntries(Object.entries(blocks.light).filter(([name]) => name.startsWith(prefix)))
      expect(declared, section).toEqual(expected)
    }
  })

  it('keeps the dark block to colours', () => {
    for (const name of Object.keys(blocks.dark)) {
      expect(name.startsWith('--app-'), `${name} in the dark block`).toBe(true)
    }
  })

  it('has the layout sizes', () => {
    for (const [name, value] of scaleEntries(look.layout)) {
      expect(firstDeclaration(name), `--${name}`).toBe(px(value))
    }
  })

  it('uses the steps of the scales and nothing else', () => {
    expect(scaleEntries(look.spacing).map(([, value]) => value)).toEqual([4, 8, 12, 16, 24, 32, 6, 10, 14, 18, 22])
    expect(scaleEntries(look.type).map(([, value]) => value)).toEqual([11, 12, 13, 14, 15, 17, 18, 19, 20, 26, 28, 34, 44, 46, 11, 28])
    expect(scaleEntries(look.corners).map(([, value]) => value)).toEqual([26, 18, 16, 14, 12, 11, 10, 7, 6, 3, 20, 22, 999, 12, 16])
    expect(scaleEntries(look.motion).slice(0, 3).map(([, value]) => value)).toEqual(['120ms', '150ms', '200ms'])
  })

  it('has declarations for both appearance blocks', () => {
    expect(Object.keys(declarations(css, LIGHT_SELECTOR)).length).toBeGreaterThan(40)
    expect(Object.keys(declarations(css, DARK_SELECTOR)).length).toBeGreaterThan(10)
  })
})

describe('the window colours match the same roles', () => {
  const hex = (value: string): string => value.toLowerCase()

  it('maps the window colours to page, ink, ink2, quiet and hairline', () => {
    expect(look.windowColours).toMatchObject({
      electronBackground: 'page',
      offlinePage: { '--bg': 'page', '--ink': 'ink', '--muted': 'ink2', '--button': 'quiet', '--line': 'hairline' },
    })
  })

  it('gives Electron windows the page colour', () => {
    const main = readRepo('electron/main.cjs')
    const block = main.match(/const THEME_BACKGROUND_COLORS = \{([^}]*)\}/)?.[1]
    expect(block, 'THEME_BACKGROUND_COLORS').toBeDefined()
    const page = look.tokens[look.windowColours.electronBackground]!
    expect(block!.match(/light:\s*'(#[0-9a-fA-F]{6})'/)?.[1]).toBeDefined()
    expect(hex(block!.match(/light:\s*'(#[0-9a-fA-F]{6})'/)![1]!)).toBe(hex(page.light))
    expect(hex(block!.match(/dark:\s*'(#[0-9a-fA-F]{6})'/)![1]!)).toBe(hex(page.dark))
  })

  it('gives the offline page the same colours, light and by prefers-color-scheme dark', () => {
    const offline = readRepo('electron/remote-offline.css')
    const clean = stripComments(offline)
    const lightBody = clean.match(/:root\s*\{([^}]*)\}/)![1]!
    const darkBody = clean.match(/prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}/)![1]!
    const read = (body: string): Record<string, string> =>
      Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim().toLowerCase()]))
    const light = read(lightBody)
    const dark = read(darkBody)
    expect(Object.keys(light).sort()).toEqual(Object.keys(look.windowColours.offlinePage).sort())
    for (const [name, role] of Object.entries(look.windowColours.offlinePage)) {
      expect(light[name], `${name} light`).toBe(hex(look.tokens[role]!.light))
      expect(dark[name], `${name} dark`).toBe(hex(look.tokens[role]!.dark))
    }
  })
})

describe('the landing set', () => {
  it('freezes the landing set at the earlier values', () => {
    expect(look.landingPage.tokens).toEqual({
      ground: { light: '#EFEFEF', dark: '#181818' },
      surface: { light: '#FFFFFF', dark: '#282828' },
      surface2: { light: '#F6F6F6', dark: '#202020' },
      hairline: { light: '#DDDDDD', dark: '#383838' },
      cellOutline: { light: '#A5A5A5', dark: '#888888' },
      ink: { light: '#1B1B1B', dark: '#F1F1F1' },
      ink2: { light: '#525252', dark: '#B4B4B4' },
      ink3: { light: '#676767', dark: '#989898' },
      accent: { light: '#A63864', dark: '#EB84BB' },
      accentSoft: {
        light: 'color-mix(in srgb, var(--app-accent) 10%, transparent)',
        dark: 'color-mix(in srgb, var(--app-accent) 16%, transparent)',
      },
      onPrimary: { light: '#FFFFFF', dark: '#181818' },
      green: { light: '#2A7230', dark: '#7BC67E' },
      amber: { light: '#8A5300', dark: '#F0B44C' },
      shade: { light: '#000000', dark: '#000000' },
      shadow: {
        light: '0 1px 2px color-mix(in srgb, var(--app-shade) 12%, transparent)',
        dark: '0 1px 2px color-mix(in srgb, var(--app-shade) 36%, transparent)',
      },
    })
    expect(look.landingPage.corners).toEqual({ control: 8, card: 12, window: 16, pill: 999 })
    expect(look.landingPage.spacing).toEqual({ 1: 4, 2: 8, 3: 12, 4: 16, 5: 24, 6: 32 })
    expect(look.landingPage.type).toEqual({ tag: 11, meta: 12, body: 13, lead: 15, title: 17, page: 22, lane: 28 })
  })
})

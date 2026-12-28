// @vitest-environment jsdom
// Release 5 (A3): the one lanes element paints wherever it is mounted, never by looking for Home's grid.
import { expect, it } from 'vitest'
import { installAgentsHome } from '../../public/agents-home.js'

it('paints its own element, mounted outside any dashboard grid', () => {
  const home = installAgentsHome({ openSession: () => {} })
  const el = home.element()
  const slot = document.createElement('div')
  slot.className = 'lanes-slot'
  document.body.append(slot)
  slot.append(el)
  home.paint(null as never, { activity: [], nowMs: Date.parse('2026-12-28T12:00:00.000Z') })
  expect(el.classList.contains('reading')).toBe(false)
  expect(home.counts()).toEqual({ working: 0, quiet: 0 })
  expect(el.querySelector<HTMLElement>('.working-lane .ah-empty')!.hidden).toBe(false)
})

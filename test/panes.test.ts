import { describe, expect, it } from 'vitest'
import {
  PANE_DEFAULTS,
  RAIL_WIDTH,
  paneKeyValue,
  paneValueFromPointer,
  resolvePaneLayout,
} from '../public/panes.js'

describe('resizable pane layout', () => {
  it('opens the item pane substantially wider while preserving a useful queue', () => {
    const layout = resolvePaneLayout(1400, {})

    // UX pass, slice 2: the ask in front opens wider (520 before)
    expect(PANE_DEFAULTS.inspector).toBe(640)
    expect(layout.inspector.value).toBe(640)
    expect(layout.center).toBeGreaterThanOrEqual(400)
  })

  it('fits the inspector beside the rail and keeps the centre at least 400', () => {
    expect(resolvePaneLayout(1100, { inspector: 720 })).toMatchObject({ inspector: { value: 544 }, center: 400 })
    expect(resolvePaneLayout(1800, { inspector: 680 })).toMatchObject({ inspector: { value: 680 }, center: 964 })
    expect(resolvePaneLayout(1280, {})).toMatchObject({ inspector: { value: 640 }, center: 484 })
  })

  it('has no sidebar pane', () => {
    expect(PANE_DEFAULTS).toEqual({ inspector: 640 })
    expect(RAIL_WIDTH).toBe(64)
  })

  it('maps pointer position from the inspector\'s side of the workspace', () => {
    expect(paneValueFromPointer('inspector', 800, 1400)).toBe(572)
  })

  it('uses mirrored arrow keys and supports Home/End', () => {
    expect(paneKeyValue('inspector', 'ArrowLeft', 520, 360, 720)).toBe(536)
    expect(paneKeyValue('inspector', 'ArrowRight', 520, 360, 720)).toBe(504)
    expect(paneKeyValue('inspector', 'Home', 520, 360, 720)).toBe(360)
    expect(paneKeyValue('inspector', 'End', 520, 360, 720)).toBe(720)
    expect(paneKeyValue('inspector', 'Enter', 520, 360, 720)).toBeNull()
  })
})

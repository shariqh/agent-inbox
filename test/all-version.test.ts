// #787 All view, PR 3: the viewer's copy of main's version rule (src/all-version.ts).
import { describe, expect, it } from 'vitest'
import allChannelModule from '../electron/all-channel.cjs'
import { USAGE_FLOOR, meetsVersion } from '../src/all-version.js'

describe('the viewer\'s version rule', () => {
  it('reads a version against a floor', () => {
    expect(meetsVersion(null, '3.9.0')).toBe(true)
    expect(meetsVersion(undefined, '3.9.0')).toBe(true)
    expect(meetsVersion('3.8.0', '3.9.0')).toBe(false)
    expect(meetsVersion('2.25.2', '3.9.0')).toBe(false)
    expect(meetsVersion('3.9.0', '3.9.0')).toBe(true)
    expect(meetsVersion('3.10.0', '3.9.0')).toBe(true)
    expect(meetsVersion('4.0.0', '3.9.0')).toBe(true)
    expect(meetsVersion('3.9', '3.9.0')).toBe(false)
    expect(meetsVersion('x', '3.9.0')).toBe(false)
    expect(meetsVersion('3.9.0-rc1', '3.9.0')).toBe(false)
  })

  it('mirrors main\'s floor', () => {
    expect(USAGE_FLOOR).toBe(allChannelModule.USAGE_FLOOR)
  })
})

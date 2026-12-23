// #787 All view, PR 3: the viewer's copy of main's version rule (src/all-version.ts).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import allChannelModule from '../electron/all-channel.cjs'
import { END_MARGIN_MS, END_SKEW_MS, USAGE_END_FLOOR, USAGE_FLOOR, meetsVersion } from '../src/all-version.js'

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

  it('mirrors the floors and the skew', () => {
    expect(USAGE_FLOOR).toBe(allChannelModule.USAGE_FLOOR)
    expect(USAGE_END_FLOOR).toBe(allChannelModule.USAGE_END_FLOOR)
    expect(END_SKEW_MS).toBe(300_000)
    // the hub's own limit, read from the viewer's source
    const source = readFileSync(new URL('../src/viewer.ts', import.meta.url), 'utf8')
    const hub = /const USAGE_END_SKEW_MS = ([\d_]+)/.exec(source)
    expect(hub).not.toBeNull()
    expect(Number(hub![1]!.replaceAll('_', ''))).toBe(END_SKEW_MS)
    // the viewer stops asking short of the hub's limit, which leaves room for the Date header's second, the end's rounding and the trip
    expect(END_MARGIN_MS).toBe(10_000)
    expect(END_SKEW_MS - END_MARGIN_MS).toBe(290_000)
  })
})

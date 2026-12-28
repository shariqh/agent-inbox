// Release 5 (spec 4.6, F3): the tiles' dot-matrix figures and the tools' shapes, pure.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { dotFigure, toolShape } from '../public/agent-figures.js'

describe('dotFigure', () => {
  it('draws digits as 5 by 7 dots, one blank column apart, and keeps units as text', () => {
    const f = dotFigure('17h 5m')
    expect(f.label).toBe('17h 5m')
    expect(f.parts.map((p) => p.kind)).toEqual(['dots', 'unit', 'space', 'dots', 'unit'])
    const seventeen = f.parts[0] as { width: number; circles: [number, number][] }
    expect(seventeen.width).toBe(11)
    expect(seventeen.circles).toHaveLength(21)
    expect(seventeen.circles[0]).toEqual([2.5, 0.5])
    expect(seventeen.circles.find(([x]) => x >= 6)).toEqual([6.5, 0.5])
    expect(f.parts[1]).toEqual({ kind: 'unit', text: 'h' })
    expect((f.parts[3] as { width: number }).width).toBe(5)
  })
  it('draws "." and "," one column wide and ":" in its own column', () => {
    expect((dotFigure('1.5').parts[0] as { width: number }).width).toBe(13)
    expect((dotFigure(':').parts[0] as { circles: [number, number][] }).circles).toEqual([[0.5, 2.5], [0.5, 5.5]])
    expect((dotFigure(',').parts[0] as { width: number }).width).toBe(1)
  })
  it("draws each of the thirteen glyphs dot for dot as the mockup's GLYPH", () => {
    const html = readFileSync(new URL('../design/one-at-a-time/index.html', import.meta.url), 'utf8')
    const block = /const GLYPH = \{\n([\s\S]*?)\n\s*\}/.exec(html)![1]!
    const rows = new Map([...block.matchAll(/^\s*(\d|'[.,:]'): \[([^\]]*)\],?$/gm)].map((m) => [m[1]!.replace(/'/g, ''), [...m[2]!.matchAll(/'([01]+)'/g)].map((r) => r[1]!)]))
    expect([...rows.keys()].join('')).toBe('0123456789.,:')
    for (const [ch, cells] of rows) {
      const circles = cells.flatMap((row, y) => [...row].flatMap((cell, x) => (cell === '1' ? [[x + 0.5, y + 0.5]] : [])))
      const part = dotFigure(ch).parts[0] as { width: number; circles: [number, number][] }
      expect([part.width, part.circles], ch).toEqual([cells[0]!.length, circles])
    }
  })
  it('keeps every glyph of the mockup: ten digits, ".", "," and ":"', () => {
    for (const ch of '0123456789') expect((dotFigure(ch).parts[0] as { width: number }).width).toBe(5)
    expect(dotFigure('1.9M').parts.map((p) => p.kind)).toEqual(['dots', 'unit'])
  })
})

describe('toolShape (F3)', () => {
  it('gives the three tools their marks and any other tool none, drawn as a circle', () => {
    expect(toolShape('claude-code')).toBe('M6 1.6 10.8 10H1.2z')
    expect(toolShape('copilot')).toBe('M6 .9 11.1 6 6 11.1.9 6z')
    expect(toolShape('opencode')).toBe('M6 .8l4.5 2.6v5.2L6 11.2 1.5 8.6V3.4z')
    expect(toolShape('other')).toBeNull()
  })
})

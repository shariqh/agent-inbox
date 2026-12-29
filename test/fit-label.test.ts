import { describe, expect, it } from 'vitest'
import { fitLabel } from '../public/timeline.js'

const m = (text: string) => text.length * 10
describe('fitLabel (release 5, T4)', () => {
  it('keeps a task that fits', () => expect(fitLabel('Weeding the beds', 220, m)).toBe('Weeding the beds'))
  it('cuts at a whole word, with an ellipsis', () => expect(fitLabel('Sorting the spice rack by colour and name', 220, m)).toBe('Sorting the spice…'))
  it('never cuts below two words', () => {
    expect(fitLabel('Supercalifragilistic expialidocious words here', 50, m)).toBe('Supercalifragilistic expialidocious…')
    expect(fitLabel('Supercalifragilistic expialidocious', 50, m)).toBe('Supercalifragilistic expialidocious')
  })
  it('takes another floor', () => expect(fitLabel('one two three four', 60, m, { minWords: 1 })).toBe('one…'))
})

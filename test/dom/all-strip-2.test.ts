// @vitest-environment jsdom
// #787 All view, Task 7.1: in All the page under the strip is live: nothing is inert and no key is stopped. Moved
// from all-strip.test.ts in release 6 (W47): J reaches initKeys, so its test is its file's first and only one.
// Synthetic values: studio `ab12cd34`; projects garden, kitchen.
import { describe, expect, it } from 'vitest'
import { ask, freshDb } from '../all-fixtures.js'
import { advanceClock, rows, settle, useDomTest } from './harness.js'
import { bootAll, useAllBridges } from './all-page.js'

useDomTest()
useAllBridges()

const strip = () => document.getElementById('hubStrip')

function seed() {
  const laptop = freshDb()
  const studio = freshDb()
  ask(laptop, { project: 'garden', title: 'Pick a tomato variety' })
  advanceClock()
  ask(laptop, { project: 'kitchen', title: 'Print new labels for the spice rack?' })
  advanceClock()
  ask(studio, { project: 'garden', title: 'Order the new drip line now?' })
  return { laptop, studio }
}

describe('the strip in All', () => {
  it('leaves the page live in All', async () => {
    const { laptop, studio } = seed()
    await bootAll(laptop, studio)
    await settle()
    expect(strip()).not.toBeNull()
    expect(document.querySelector('[inert]:not(#askMeasure)')).toBeNull()
    const event = new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true })
    document.dispatchEvent(event)
    await settle()
    expect(event.defaultPrevented).toBe(true)
    // release 6 (L9): J brings the next ask forward, focus on its title inside its line
    expect(document.activeElement).toBe(document.getElementById('askTitle'))
    expect(rows().some((line) => line.contains(document.activeElement))).toBe(true)
  })
})
